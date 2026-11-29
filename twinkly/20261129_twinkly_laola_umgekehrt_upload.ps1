# Fuegt die Szene "Laola Umgekehrt" hinzu (wie Laola Langsam, aber von LED 400 nach LED 1; fuer das Kinderzimmer). Loescht NICHTS, ersetzt nichts.
# Aufruf (im Ordner mit der .bin-Datei):
#   powershell -ExecutionPolicy Bypass -File .\20261129_twinkly_laola_upload.ps1
#   powershell -ExecutionPolicy Bypass -File .\20261129_twinkly_laola_upload.ps1 -HostName 192.168.178.50
# Datei: 20261129_twinkly_laola_rot_umgekehrt.bin (192 Frames, 400 LEDs, 12 fps, rgbw_raw, 307200 Bytes)
# Danach wird die vorherige Szene und der vorherige LED-Modus wiederhergestellt.

param(
    [string]$HostName = "twinkly-25ade1.fritz.box"
)

$ErrorActionPreference = "Stop"
$MovieName = "Laola Umgekehrt"
$File = "20261129_twinkly_laola_rot_umgekehrt.bin"
$Frames = 192; $Leds = 400; $Fps = 12; $BytesPerLed = 4
$ExpectedBytes = $Frames * $Leds * $BytesPerLed   # 307200
$base = "http://$HostName/xled/v1"
$script:hdr = @{}

# ---------------------------------------------------------------- Hilfsfunktionen (aus dem Kerzen-Uploader)

function Check($r, $what) {
    if ($r.code -ne 1000) { throw "Twinkly meldet Fehler bei ${what}: code=$($r.code) $($r | ConvertTo-Json -Compress)" }
    return $r
}

function Send-Raw($method, $path, $obj, $bytes, $timeout) {
    $args2 = @{ Method = $method; Uri = "$base$path"; Headers = $script:hdr; TimeoutSec = $timeout }
    if ($null -ne $bytes) {
        $args2.ContentType = "application/octet-stream"
        $args2.Body = $bytes
    } elseif ($null -ne $obj) {
        $args2.ContentType = "application/json"
        $args2.Body = ($obj | ConvertTo-Json -Compress)
    }
    $r = Invoke-RestMethod @args2
    return (Check $r "$method $path")
}

function Connect-Twinkly {
    $rnd = New-Object byte[] 32
    (New-Object Security.Cryptography.RNGCryptoServiceProvider).GetBytes($rnd)
    $script:hdr = @{}
    $login = Send-Raw "Post" "/login" @{ challenge = [Convert]::ToBase64String($rnd) } $null 15
    $script:hdr = @{ "X-Auth-Token" = $login.authentication_token }
    Send-Raw "Post" "/verify" @{ "challenge-response" = $login."challenge-response" } $null 15 | Out-Null
}

function Test-AuthError($err) {
    $txt = "$($err.Exception.Message) $($err.ErrorDetails.Message)"
    if ($txt -match "401" -or $txt -match "Invalid Token") { return $true }
    try { if ([int]$err.Exception.Response.StatusCode -eq 401) { return $true } } catch {}
    return $false
}

# Bei 401 / "Invalid Token" (Home Assistant loggt sich zwischendurch ein) neu einloggen, genau einmal wiederholen.
function Invoke-Tw($method, $path, $obj, $bytes, $timeout) {
    if (-not $timeout) { $timeout = 15 }
    try {
        return (Send-Raw $method $path $obj $bytes $timeout)
    } catch {
        $e = $_
        if (-not (Test-AuthError $e)) { throw }
        Write-Host "  (Token ungueltig - logge neu ein und wiederhole $method $path)"
        Connect-Twinkly
        return (Send-Raw $method $path $obj $bytes $timeout)
    }
}

function Show-Movies($m) {
    foreach ($x in $m.movies) {
        Write-Host ("  - {0,-16} frames={1} id={2}" -f $x.name, $x.frames_number, $x.id)
    }
    Write-Host "  available_frames: $($m.available_frames)"
}

# ---------------------------------------------------------------- 1. Datei pruefen

Write-Host "Pruefe Datei ..."
if ($MovieName.Length -gt 15) { throw "Name '$MovieName' ist zu lang (max. 15 Zeichen)." }
$p = Join-Path (Get-Location) $File
if (-not (Test-Path $p)) { $p = Join-Path $PSScriptRoot $File }
if (-not (Test-Path $p)) { throw "Datei $File nicht gefunden. Sie muss im selben Ordner wie dieses Skript liegen. Nichts geaendert." }
$size = (Get-Item $p).Length
if ($size -ne $ExpectedBytes) { throw "Datei $File hat $size Bytes, erwartet $ExpectedBytes. Nichts geaendert." }
Write-Host "  ok: $File ($size Bytes)"
$data = [IO.File]::ReadAllBytes($p)

# ---------------------------------------------------------------- 2. Login, Kette pruefen

Write-Host "Verbinde mit $HostName ..."
try {
    Connect-Twinkly
} catch {
    throw "Kette unter '$HostName' nicht erreichbar. IP aus Twinkly-App oder FRITZ!Box nehmen und mit -HostName angeben. ($($_.Exception.Message))"
}
Write-Host "Login ok."

$g = Invoke-Tw "Get" "/gestalt" $null $null 15
if ($g.number_of_led -ne $Leds -or $g.led_profile -ne "RGBW") { throw "Unerwartete Kette: $($g.number_of_led) LEDs, Profil $($g.led_profile). Nichts geaendert." }
Write-Host "Kette: $($g.number_of_led) LEDs, Profil $($g.led_profile), Firmware $($g.fw_family)."

$m = Invoke-Tw "Get" "/movies" $null $null 15
Write-Host "Vorhandene Szenen auf der Kette:"
Show-Movies $m

if (@($m.movies | Where-Object { $_.name -eq $MovieName }).Count -gt 0) {
    Write-Host ""
    Write-Host "Szene '$MovieName' existiert bereits auf der Kette. Es wurde NICHTS geaendert."
    exit 0
}
if ([int]$m.available_frames -lt $Frames) {
    throw "Zu wenig freier Speicher: available_frames=$($m.available_frames), benoetigt $Frames. Nichts geaendert."
}

# ---------------------------------------------------------------- 3. Aktuellen Zustand merken

$prevId = $null
$prevMode = $null
try {
    $cur = Invoke-Tw "Get" "/movies/current" $null $null 15
    $prevId = $cur.id
} catch { Write-Host "Aktuelle Szene nicht lesbar: $($_.Exception.Message)" }
try {
    $lm = Invoke-Tw "Get" "/led/mode" $null $null 15
    $prevMode = $lm.mode
} catch { Write-Host "LED-Modus nicht lesbar: $($_.Exception.Message)" }
Write-Host "Merke: aktuelle Szene id=$prevId, LED-Modus=$prevMode"
$restoreMode = $prevMode
if (-not $restoreMode -or $restoreMode -eq "off") { $restoreMode = "movie" }

# ---------------------------------------------------------------- 4. Hochladen (nur hinzufuegen)

$modeOff = $false
try {
    Invoke-Tw "Post" "/led/mode" @{ mode = "off" } $null 15 | Out-Null
    $modeOff = $true

    $uid = ([guid]::NewGuid().ToString()).ToUpper()
    $desc = [ordered]@{ name = $MovieName; unique_id = $uid; descriptor_type = "rgbw_raw"; leds_per_frame = $Leds; frames_number = $Frames; fps = $Fps }
    Write-Host "Lege Szene '$MovieName' an ..."
    Invoke-Tw "Post" "/movies/new" $desc $null 15 | Out-Null
    Write-Host "  Lade $($data.Length) Bytes hoch ..."
    Invoke-Tw "Post" "/movies/full" $null $data 120 | Out-Null
    Write-Host "  Upload fertig."

    # Wiederherstellen
    if ($prevId -ne $null -and "$prevId" -ne "") {
        Invoke-Tw "Post" "/movies/current" @{ id = $prevId } $null 15 | Out-Null
    }
    Invoke-Tw "Post" "/led/mode" @{ mode = $restoreMode } $null 15 | Out-Null
    $modeOff = $false
    Write-Host "Vorheriger Zustand wiederhergestellt (Szene id=$prevId, Modus=$restoreMode)."
} catch {
    $msg = "$($_.Exception.Message) $($_.ErrorDetails.Message)"
    Write-Host "FEHLER: $msg"
    if ($modeOff) {
        try {
            if ($prevId -ne $null -and "$prevId" -ne "") {
                Invoke-Tw "Post" "/movies/current" @{ id = $prevId } $null 15 | Out-Null
            }
        } catch {}
        try {
            Invoke-Tw "Post" "/led/mode" @{ mode = $restoreMode } $null 15 | Out-Null
            Write-Host "LED-Modus wiederhergestellt ($restoreMode)."
        } catch { Write-Host "WARNUNG: LED-Modus konnte nicht wiederhergestellt werden." }
    }
    throw
}

# ---------------------------------------------------------------- 5. Abschluss

Write-Host ""
Write-Host "Szenen auf der Kette jetzt:"
Show-Movies (Invoke-Tw "Get" "/movies" $null $null 15)
Write-Host "Fertig: '$MovieName' wurde hinzugefuegt, nichts geloescht. In der Twinkly-App auswaehlen."
