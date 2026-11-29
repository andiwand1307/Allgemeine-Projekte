# Ersetzt ALLE Szenen auf der Twinkly-Kette durch 4 Kerzen-Szenen. Kein Python noetig.
# Aufruf (im Ordner, in dem auch die .bin-Dateien liegen):
#   powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzen_upload.ps1
#   powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzen_upload.ps1 -HostName 192.168.178.50
#   powershell -ExecutionPolicy Bypass -File .\20261128_twinkly_kerzen_upload.ps1 -Stil kraeftig
#
# -Stil lebendig (Default): Dateien 20261128_*  |  -Stil kraeftig: Dateien 20261129_*_kraeftig.bin
# -Stil langsam: Dateien 20261129_*_langsam.bin (kraeftig, aber langsamer)
# -Stil sehrlangsam: Dateien 20261129_*_sehrlangsam.bin (noch ruhigeres Tempo)
#
# Szenen (Name <- Datei), je 480 Frames, 400 LEDs, 12 fps, rgbw_raw:
#   Kerzenschein    <- 20261128_twinkly_kerzenlicht_lebendig_szene.bin
#   Kerze Rot       <- 20261128_twinkly_kerze_rot.bin
#   Kerze Bernstein <- 20261128_twinkly_kerze_bernstein.bin
#   Kerze Orange    <- 20261128_twinkly_kerze_orange.bin
# Mit -Stil kraeftig (gleiche Namen):
#   Kerzenschein    <- 20261129_twinkly_kerzenschein_kraeftig.bin
#   Kerze Rot       <- 20261129_twinkly_kerze_rot_kraeftig.bin
#   Kerze Bernstein <- 20261129_twinkly_kerze_bernstein_kraeftig.bin
#   Kerze Orange    <- 20261129_twinkly_kerze_orange_kraeftig.bin

param(
    [string]$HostName = "twinkly-25ade1.fritz.box",
    [ValidateSet("lebendig", "kraeftig", "langsam", "sehrlangsam")]
    [string]$Stil = "lebendig"
)

$ErrorActionPreference = "Stop"
$Frames = 480; $Leds = 400; $Fps = 12; $BytesPerLed = 4
$ExpectedBytes = $Frames * $Leds * $BytesPerLed   # 768000
$base = "http://$HostName/xled/v1"
$script:hdr = @{}

# Tabelle der Szenen, Reihenfolge = Upload-Reihenfolge. Namen max. 15 Zeichen (sonst Fehler 1111).
if ($Stil -eq "sehrlangsam") {
    $Movies = @(
        @{ Name = "Kerzenschein";    File = "20261129_twinkly_kerzenschein_sehrlangsam.bin" },
        @{ Name = "Kerze Rot";       File = "20261129_twinkly_kerze_rot_sehrlangsam.bin" },
        @{ Name = "Kerze Bernstein"; File = "20261129_twinkly_kerze_bernstein_sehrlangsam.bin" },
        @{ Name = "Kerze Orange";    File = "20261129_twinkly_kerze_orange_sehrlangsam.bin" }
    )
} elseif ($Stil -eq "langsam") {
    $Movies = @(
        @{ Name = "Kerzenschein";    File = "20261129_twinkly_kerzenschein_langsam.bin" },
        @{ Name = "Kerze Rot";       File = "20261129_twinkly_kerze_rot_langsam.bin" },
        @{ Name = "Kerze Bernstein"; File = "20261129_twinkly_kerze_bernstein_langsam.bin" },
        @{ Name = "Kerze Orange";    File = "20261129_twinkly_kerze_orange_langsam.bin" }
    )
} elseif ($Stil -eq "kraeftig") {
    $Movies = @(
        @{ Name = "Kerzenschein";    File = "20261129_twinkly_kerzenschein_kraeftig.bin" },
        @{ Name = "Kerze Rot";       File = "20261129_twinkly_kerze_rot_kraeftig.bin" },
        @{ Name = "Kerze Bernstein"; File = "20261129_twinkly_kerze_bernstein_kraeftig.bin" },
        @{ Name = "Kerze Orange";    File = "20261129_twinkly_kerze_orange_kraeftig.bin" }
    )
} else {
    $Movies = @(
        @{ Name = "Kerzenschein";    File = "20261128_twinkly_kerzenlicht_lebendig_szene.bin" },
        @{ Name = "Kerze Rot";       File = "20261128_twinkly_kerze_rot.bin" },
        @{ Name = "Kerze Bernstein"; File = "20261128_twinkly_kerze_bernstein.bin" },
        @{ Name = "Kerze Orange";    File = "20261128_twinkly_kerze_orange.bin" }
    )
}
Write-Host "Stil: $Stil"

# ---------------------------------------------------------------- Hilfsfunktionen

function Check($r, $what) {
    if ($r.code -ne 1000) { throw "Twinkly meldet Fehler bei ${what}: code=$($r.code) $($r | ConvertTo-Json -Compress)" }
    return $r
}

# Eine Anfrage ohne Wiederholung. $obj = JSON-Objekt, $bytes = Binaer-Body (nur eines von beiden).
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

# Login + Verify; setzt den Token in $script:hdr.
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

# Anfrage mit Auto-Relogin: Bei 401 / "Invalid Token" (z.B. weil Home Assistant sich
# zwischendurch eingeloggt hat) neu einloggen und GENAU EINMAL wiederholen.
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

# movies/new + movies/full fuer eine Szene. Gibt die Movie-ID zurueck (oder $null bei Fehler).
function Add-Movie($name, $data) {
    $uid = ([guid]::NewGuid().ToString()).ToUpper()
    try {
        $desc = [ordered]@{ name = $name; unique_id = $uid; descriptor_type = "rgbw_raw"; leds_per_frame = $Leds; frames_number = $Frames; fps = $Fps }
        $new = Invoke-Tw "Post" "/movies/new" $desc $null 15
        Write-Host "  Lade $($data.Length) Bytes hoch ..."
        Invoke-Tw "Post" "/movies/full" $null $data 120 | Out-Null
        $id = $new.id
        if ($null -eq $id) {
            $id = (((Invoke-Tw "Get" "/movies" $null $null 15).movies) | Where-Object { $_.unique_id -eq $uid }).id
        }
        return $id
    } catch {
        $err = "$($_.Exception.Message) $($_.ErrorDetails.Message)"
        Write-Host "  FEHLER bei '$name': $err"
    }

    # Fehler: nachsehen, was auf der Kette angekommen ist.
    try {
        $list = (Invoke-Tw "Get" "/movies" $null $null 15).movies
    } catch {
        Write-Host "  FEHLER: Szenenliste nicht lesbar, '$name' wird uebersprungen."
        return $null
    }
    $same = $list | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if ($same) {
        if ($same.frames_number -eq $Frames) {
            Write-Host "  '$name' ist trotz Fehlermeldung vollstaendig angekommen - ok."
            return $same.id
        }
        Write-Host "  WARNUNG: '$name' existiert, ist aber unvollstaendig (frames=$($same.frames_number))."
        Write-Host "           Bitte in der Twinkly-App loeschen und das Skript erneut starten. Mache mit der naechsten Szene weiter."
        return $null
    }
    Write-Host "  '$name' ist nicht auf der Kette - zweiter Versuch ..."
    try {
        $uid = ([guid]::NewGuid().ToString()).ToUpper()
        $desc = [ordered]@{ name = $name; unique_id = $uid; descriptor_type = "rgbw_raw"; leds_per_frame = $Leds; frames_number = $Frames; fps = $Fps }
        $new = Invoke-Tw "Post" "/movies/new" $desc $null 15
        Invoke-Tw "Post" "/movies/full" $null $data 120 | Out-Null
        return $new.id
    } catch {
        Write-Host "  FEHLER: '$name' konnte nicht hochgeladen werden: $($_.Exception.Message) $($_.ErrorDetails.Message)"
        Write-Host "          Mache mit der naechsten Szene weiter."
        return $null
    }
}

# ---------------------------------------------------------------- 1. Dateien pruefen

Write-Host "Pruefe Dateien ..."
$bins = @{}
foreach ($mv in $Movies) {
    if ($mv.Name.Length -gt 15) { throw "Name '$($mv.Name)' ist zu lang (max. 15 Zeichen). Abbruch, nichts geaendert." }
    $p = Join-Path (Get-Location) $mv.File
    if (-not (Test-Path $p)) { $p = Join-Path $PSScriptRoot $mv.File }
    if (-not (Test-Path $p)) { throw "Datei $($mv.File) nicht gefunden. Alle .bin-Dateien in denselben Ordner wie dieses Skript legen. Abbruch, nichts geaendert." }
    $size = (Get-Item $p).Length
    if ($size -ne $ExpectedBytes) { throw "Datei $($mv.File) hat $size Bytes, erwartet $ExpectedBytes. Abbruch, nichts geaendert." }
    $bins[$mv.Name] = $p
    Write-Host "  ok: $($mv.File) ($size Bytes) -> '$($mv.Name)'"
}

# ---------------------------------------------------------------- 2. Login, Kette pruefen

Write-Host "Verbinde mit $HostName ..."
try {
    Connect-Twinkly
} catch {
    throw "Kette unter '$HostName' nicht erreichbar. IP aus Twinkly-App oder FRITZ!Box nehmen und mit -HostName angeben. ($($_.Exception.Message))"
}
Write-Host "Login ok."

$g = Invoke-Tw "Get" "/gestalt" $null $null 15
if ($g.number_of_led -ne $Leds -or $g.led_profile -ne "RGBW") { throw "Unerwartete Kette: $($g.number_of_led) LEDs, Profil $($g.led_profile). Abbruch, nichts geaendert." }
Write-Host "Kette: $($g.number_of_led) LEDs, Profil $($g.led_profile), Firmware $($g.fw_family)."

$m = Invoke-Tw "Get" "/movies" $null $null 15
Write-Host "Vorhandene Szenen auf der Kette:"
Show-Movies $m

# ---------------------------------------------------------------- 3. Bestaetigung

Write-Host ""
Write-Host "Alle Szenen auf der Kette werden geloescht und durch die 4 Kerzen ersetzt:"
foreach ($mv in $Movies) { Write-Host "  + $($mv.Name)" }
$answer = Read-Host "Zum Fortfahren 'ja' eingeben"
if ($answer -ne "ja") { throw "Abgebrochen, nichts geaendert." }

# ---------------------------------------------------------------- 4. Alles loeschen

Invoke-Tw "Post" "/led/mode" @{ mode = "off" } $null 15 | Out-Null
try { Invoke-Tw "Delete" "/playlist" $null $null 15 | Out-Null; Write-Host "Playlist geloescht." }
catch { Write-Host "Playlist loeschen nicht moeglich (wird ignoriert): $($_.Exception.Message)" }
try { Invoke-Tw "Delete" "/movies" $null $null 30 | Out-Null; Write-Host "Alle Szenen geloescht." }
catch { Write-Host "Szenen loeschen meldet Fehler: $($_.Exception.Message) $($_.ErrorDetails.Message)" }

$m = Invoke-Tw "Get" "/movies" $null $null 15
if (@($m.movies).Count -gt 0) {
    Write-Host "Noch vorhandene Szenen:"
    Show-Movies $m
    try { Invoke-Tw "Post" "/led/mode" @{ mode = "movie" } $null 15 | Out-Null } catch {}
    throw "Die Szenen konnten nicht per Skript geloescht werden. Bitte in der Twinkly-App alle Szenen loeschen und dieses Skript danach erneut starten."
}
Write-Host "Szenenliste ist leer, freie Frames: $($m.available_frames)."

# ---------------------------------------------------------------- 5. Hochladen

$ids = @{}
$n = 0
foreach ($mv in $Movies) {
    $n++
    Write-Host "[$n/$($Movies.Count)] Lege Szene '$($mv.Name)' an ..."
    $data = [IO.File]::ReadAllBytes($bins[$mv.Name])
    $id = Add-Movie $mv.Name $data
    if ($null -ne $id) { $ids[$mv.Name] = $id; Write-Host "  fertig (id=$id)." }
}

# ---------------------------------------------------------------- 6. Abschluss

if ($ids.ContainsKey("Kerzenschein")) {
    Invoke-Tw "Post" "/movies/current" @{ id = $ids["Kerzenschein"] } $null 15 | Out-Null
} else {
    Write-Host "WARNUNG: 'Kerzenschein' fehlt - aktuelle Szene wird nicht gesetzt."
}
Invoke-Tw "Post" "/led/mode" @{ mode = "movie" } $null 15 | Out-Null
Invoke-Tw "Post" "/led/out/brightness" ([ordered]@{ mode = "enabled"; type = "A"; value = 100 }) $null 15 | Out-Null

Write-Host ""
Write-Host "Szenen auf der Kette jetzt:"
Show-Movies (Invoke-Tw "Get" "/movies" $null $null 15)
if ($ids.Count -eq $Movies.Count) { Write-Host "Fertig: alle $($Movies.Count) Kerzen-Szenen sind hochgeladen, 'Kerzenschein' laeuft." }
else { Write-Host "Fertig, aber nur $($ids.Count) von $($Movies.Count) Szenen sind hochgeladen - siehe Meldungen oben." }
