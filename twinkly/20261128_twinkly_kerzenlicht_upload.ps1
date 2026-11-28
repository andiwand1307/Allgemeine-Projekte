# Laedt die fertige Kerzenlicht-Szene auf die Twinkly-Kette. Kein Python noetig.
# Aufruf (im Ordner, in dem auch die .bin-Datei liegt):
#   powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzenlicht_upload.ps1
#   powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzenlicht_upload.ps1 -HostName 192.168.178.50

param(
    [string]$HostName = "twinkly-25ade1.fritz.box",
    [string]$Name = "Kerzenlicht",
    [string]$BinFile = "20261128_twinkly_kerzenlicht_szene.bin"
)

$ErrorActionPreference = "Stop"
$Frames = 480; $Leds = 400; $Fps = 12; $BytesPerLed = 4
$base = "http://$HostName/xled/v1"

function Check($r, $what) {
    if ($r.code -ne 1000) { throw "Twinkly meldet Fehler bei ${what}: code=$($r.code) $($r | ConvertTo-Json -Compress)" }
    return $r
}
function PostJson($path, $obj, $hdr) {
    $json = $obj | ConvertTo-Json -Compress
    Check (Invoke-RestMethod -Method Post -Uri "$base$path" -Headers $hdr -ContentType "application/json" -Body $json -TimeoutSec 15) $path
}

$binPath = Join-Path (Get-Location) $BinFile
if (-not (Test-Path $binPath)) { $binPath = Join-Path $PSScriptRoot $BinFile }
if (-not (Test-Path $binPath)) { throw "Datei $BinFile nicht gefunden. Bitte in denselben Ordner wie dieses Skript legen." }
$data = [IO.File]::ReadAllBytes($binPath)
if ($data.Length -ne $Frames * $Leds * $BytesPerLed) { throw "Datei hat $($data.Length) Bytes, erwartet $($Frames * $Leds * $BytesPerLed)." }

Write-Host "Verbinde mit $HostName ..."
try {
    $rnd = New-Object byte[] 32
    (New-Object Security.Cryptography.RNGCryptoServiceProvider).GetBytes($rnd)
    $login = PostJson "/login" @{ challenge = [Convert]::ToBase64String($rnd) } @{}
} catch {
    throw "Kette unter '$HostName' nicht erreichbar. IP aus Twinkly-App oder FRITZ!Box nehmen und mit -HostName angeben. ($($_.Exception.Message))"
}
$hdr = @{ "X-Auth-Token" = $login.authentication_token }
PostJson "/verify" @{ "challenge-response" = $login."challenge-response" } $hdr | Out-Null
Write-Host "Login ok."

$g = Check (Invoke-RestMethod -Uri "$base/gestalt" -Headers $hdr) "/gestalt"
if ($g.number_of_led -ne $Leds -or $g.led_profile -ne "RGBW") { throw "Unerwartete Kette: $($g.number_of_led) LEDs, Profil $($g.led_profile). Abbruch, nichts geaendert." }

$m = Check (Invoke-RestMethod -Uri "$base/movies" -Headers $hdr) "/movies"
Write-Host ("Vorhandene Szenen: " + (($m.movies | ForEach-Object { $_.name }) -join ", "))
if ($m.movies | Where-Object { $_.name -eq $Name }) { throw "Es gibt schon eine Szene '$Name'. Abbruch, nichts geaendert." }
if ($null -ne $m.available_frames -and $m.available_frames -lt $Frames) { throw "Nur $($m.available_frames) freie Frames, brauche $Frames. Abbruch, nichts geaendert." }

if ($Name.Length -gt 15) { throw "Name '$Name' ist zu lang (max. 15 Zeichen). Abbruch, nichts geaendert." }
PostJson "/led/mode" @{ mode = "off" } $hdr | Out-Null
try {
$uid = ([guid]::NewGuid().ToString()).ToUpper()
$new = PostJson "/movies/new" ([ordered]@{ name = $Name; unique_id = $uid; descriptor_type = "rgbw_raw"; leds_per_frame = $Leds; frames_number = $Frames; fps = $Fps }) $hdr
Write-Host "Lade $($data.Length) Bytes hoch ..."
$up = Check (Invoke-RestMethod -Method Post -Uri "$base/movies/full" -Headers $hdr -ContentType "application/octet-stream" -Body $data -TimeoutSec 120) "/movies/full"
} catch {
    try { PostJson "/led/mode" @{ mode = "movie" } $hdr | Out-Null } catch {}
    throw "Upload fehlgeschlagen, Kette laeuft wieder mit der vorherigen Szene. ($($_.Exception.Message) $($_.ErrorDetails.Message))"
}

$id = $new.id
if ($null -eq $id) {
    $id = ((Invoke-RestMethod -Uri "$base/movies" -Headers $hdr).movies | Where-Object { $_.unique_id -eq $uid }).id
}
if ($null -ne $id) { PostJson "/movies/current" @{ id = $id } $hdr | Out-Null }
PostJson "/led/mode" @{ mode = "movie" } $hdr | Out-Null
PostJson "/led/out/brightness" ([ordered]@{ mode = "enabled"; type = "A"; value = 100 }) $hdr | Out-Null
Write-Host "Fertig: Szene '$Name' laeuft (40 s Loop, Helligkeit 100 %)."
