<#
  GuardiEl - Herramienta de instalación de cámaras ICSee (Testigo T889 y similares)

  Se ejecuta en una PC con Windows conectada al WiFi del cliente (doble clic en instalar-camaras.cmd).
  1. Revisa la red y la IP pública de la casa (avisa si hay CGNAT).
  2. Encuentra solo las cámaras (las ICSee abren el puerto 34567) con su IP y MAC.
  3. Pide el usuario y la contraseña de ICSee de cada una, los comprueba y la hace girar para que veas cuál es.
  4. Asigna IP fijas (.51, .52...) y puertos del router (34561, 34562...).
  5. Muestra y guarda en un reporte (Escritorio) lo que hay que cargar en el router de Antel y en el panel.
  6. Opcional: carga las cámaras en el panel admin sola y, al final, prueba cada una contra el servidor.

  Las contraseñas solo quedan en memoria mientras corre: no se guardan en ningún archivo.

  Opciones:
    -SoloBuscar        solo muestra la red y las cámaras encontradas (no pide nada)
    -Servidor <host>   servidor de GuardiEl (por defecto seguridad.pckairos.cloud)
#>
param(
  [switch]$SoloBuscar,
  [string]$Servidor = "seguridad.pckairos.cloud"
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$PUERTO_ICSEE = 34567
$PRIMER_PUERTO_ROUTER = 34561
$PRIMERA_IP_FIJA = 51
# Comienzo de la MAC de las cámaras ICSee / Xiongmai (el fabricante). Si aparece otra marca de ICSee, se agrega acá.
$MACS_ICSEE = @("30:ff:f6")

# =====================================================================================================
# Pantalla
# =====================================================================================================
function Titulo([string]$t) {
  Write-Host ""
  Write-Host ("=" * 72) -ForegroundColor DarkCyan
  Write-Host "  $t" -ForegroundColor Cyan
  Write-Host ("=" * 72) -ForegroundColor DarkCyan
}
function Ok([string]$t) { Write-Host "  [OK] $t" -ForegroundColor Green }
function Aviso([string]$t) { Write-Host "  [!]  $t" -ForegroundColor Yellow }
function Mal([string]$t) { Write-Host "  [X]  $t" -ForegroundColor Red }
function Info([string]$t) { Write-Host "  $t" }

function Preguntar([string]$t, [string]$porDefecto = "") {
  $extra = ""
  if ($porDefecto) { $extra = " [$porDefecto]" }
  $r = Read-Host "  $t$extra"
  if ([string]::IsNullOrWhiteSpace($r)) { return $porDefecto }
  return $r.Trim()
}

function PreguntarSiNo([string]$t, [bool]$porDefecto = $true) {
  $op = "S/n"
  if (-not $porDefecto) { $op = "s/N" }
  while ($true) {
    $r = Read-Host "  $t ($op)"
    if ([string]::IsNullOrWhiteSpace($r)) { return $porDefecto }
    switch -Regex ($r.Trim().ToLower()) {
      "^(s|si|sí|y|yes)$" { return $true }
      "^(n|no)$" { return $false }
    }
  }
}

function LeerClave([string]$t) {
  $seguro = Read-Host "  $t" -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

# =====================================================================================================
# Red
# =====================================================================================================
function EsIpPrivada([string]$ip) {
  if (-not $ip) { return $false }
  $p = $ip.Split(".") | ForEach-Object { [int]$_ }
  if ($p[0] -eq 10) { return $true }
  if ($p[0] -eq 172 -and $p[1] -ge 16 -and $p[1] -le 31) { return $true }
  if ($p[0] -eq 192 -and $p[1] -eq 168) { return $true }
  if ($p[0] -eq 100 -and $p[1] -ge 64 -and $p[1] -le 127) { return $true }
  return $false
}

function ObtenerRedLocal {
  $conf = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" } | Select-Object -First 1
  if (-not $conf) { throw "La PC no está conectada a ninguna red con internet. Conectala al WiFi del cliente." }
  $ip = ($conf.IPv4Address | Select-Object -First 1).IPAddress
  [pscustomobject]@{
    IpPc      = $ip
    Router    = $conf.IPv4DefaultGateway.NextHop
    Base      = ($ip.Split(".")[0..2] -join ".")
    Adaptador = $conf.InterfaceAlias
  }
}

function RevisarInternet {
  $publica = $null
  try { $publica = ([string](Invoke-RestMethod "https://api.ipify.org" -TimeoutSec 15)).Trim() } catch {}
  # Segundo salto hacia internet: si es una dirección 100.64-127.x, el proveedor usa CGNAT
  $salto2 = $null
  try {
    $lineas = tracert -d -h 3 -w 1500 8.8.8.8 2>$null
    foreach ($l in $lineas) {
      if ($l -match "^\s*2\s.*?((\d{1,3}\.){3}\d{1,3})\s*$") { $salto2 = $Matches[1] }
    }
  } catch {}
  $cgnat = "desconocido"
  if ($salto2) {
    $p = $salto2.Split(".") | ForEach-Object { [int]$_ }
    if ($p[0] -eq 100 -and $p[1] -ge 64 -and $p[1] -le 127) { $cgnat = "si" }
    elseif (EsIpPrivada $salto2) { $cgnat = "posible" }
    else { $cgnat = "no" }
  }
  $servidorIp = $null
  try {
    $servidorIp = (Resolve-DnsName $Servidor -Type A -ErrorAction Stop | Where-Object { $_.IPAddress } | Select-Object -First 1).IPAddress
  } catch {}
  [pscustomobject]@{ Publica = $publica; Salto2 = $salto2; Cgnat = $cgnat; ServidorIp = $servidorIp }
}

function FormatearMac([string]$mac) {
  if (-not $mac) { return "" }
  return ($mac -replace "-", ":").ToLower()
}

<#
  Busca las cámaras sin "golpear" de más: las ICSee bloquean por un rato al equipo que les prueba varios
  puertos de golpe (protección contra escaneos). Por eso:
  1. Ping a toda la red: así Windows aprende la MAC de cada equipo y sabemos qué IP están ocupadas.
  2. Cámara = equipo con MAC del fabricante de las ICSee (30:FF:F6...), aunque no conteste.
  3. Una sola conexión al puerto 34567 por equipo (nada de otros puertos): confirma que contesta y encuentra
     ICSee de otra MAC.
#>
function BuscarCamaras([string]$base) {
  $pings = New-Object System.Collections.ArrayList
  foreach ($n in 1..254) {
    $ip = "$base.$n"
    $pg = New-Object System.Net.NetworkInformation.Ping
    [void]$pings.Add([pscustomobject]@{ Ip = $ip; Tarea = $pg.SendPingAsync($ip, 1500) })
  }
  Start-Sleep -Milliseconds 2500

  $ocupadas = @{}
  $vivas = @{}
  foreach ($pg in $pings) {
    if ($pg.Tarea.Status -eq "RanToCompletion" -and $pg.Tarea.Result.Status -eq "Success") { $ocupadas[$pg.Ip] = $true; $vivas[$pg.Ip] = $true }
  }
  # La tabla de vecinos de Windows: IP + MAC de cada equipo visto (también los que no responden al ping)
  $macs = @{}
  Get-NetNeighbor -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -like "$base.*" -and $_.State -ne "Unreachable" -and $_.LinkLayerAddress -and $_.LinkLayerAddress -notmatch "^(00-){5}00$|^(FF-){5}FF$" } |
    ForEach-Object { $ocupadas[$_.IPAddress] = $true; $macs[$_.IPAddress] = FormatearMac $_.LinkLayerAddress }

  # Una sola conexión al 34567 por equipo
  $intentos = New-Object System.Collections.ArrayList
  foreach ($ip in $ocupadas.Keys) {
    $c = New-Object System.Net.Sockets.TcpClient
    [void]$intentos.Add([pscustomobject]@{ Ip = $ip; Cliente = $c; Tarea = $c.ConnectAsync($ip, $PUERTO_ICSEE) })
  }
  Start-Sleep -Milliseconds 3500
  $contestan = @{}
  foreach ($i in $intentos) {
    if ($i.Tarea.Status -eq "RanToCompletion" -and $i.Cliente.Connected) { $contestan[$i.Ip] = $true }
    try { $i.Cliente.Close() } catch {}
  }

  $camaras = @()
  foreach ($ip in $ocupadas.Keys) {
    $mac = $macs[$ip]
    $porMac = $false
    if ($mac) { foreach ($prefijo in $MACS_ICSEE) { if ($mac.StartsWith($prefijo)) { $porMac = $true } } }
    if ($porMac -or $contestan.ContainsKey($ip)) {
      $camaras += [pscustomobject]@{ Ip = $ip; Mac = $mac; Tipo = "ICSee"; Contesta = [bool]$contestan.ContainsKey($ip); Viva = [bool]$vivas.ContainsKey($ip) }
    }
  }
  # Windows recuerda un rato la IP vieja de una cámara que cambió de IP: se queda con la que está viva
  $unicas = @()
  foreach ($g in ($camaras | Group-Object { if ($_.Mac) { $_.Mac } else { $_.Ip } })) {
    $unicas += ($g.Group | Sort-Object @{ Expression = { $_.Contesta }; Descending = $true }, @{ Expression = { $_.Viva }; Descending = $true } | Select-Object -First 1)
  }
  $orden = $unicas | Sort-Object { [int]($_.Ip.Split(".")[3]) }
  [pscustomobject]@{ Camaras = @($orden); Ocupadas = $ocupadas }
}

# Una sola conexión al 34567 (para ver si la cámara ya contesta, por ejemplo después de reiniciarla)
function CamaraContesta([string]$ip) {
  $c = New-Object System.Net.Sockets.TcpClient
  $ok = $false
  try { $ok = $c.ConnectAsync($ip, $PUERTO_ICSEE).Wait(4000) -and $c.Connected } catch {}
  $c.Close()
  return $ok
}

# =====================================================================================================
# Protocolo propio de ICSee (DVRIP, puerto 34567): el mismo que usa el servidor (backend/src/modules/camaras/dvrip.ts)
# =====================================================================================================
function HashSofia([string]$clave) {
  $md5 = [System.Security.Cryptography.MD5]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($clave))
  $abc = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
  $s = ""
  for ($i = 0; $i -lt 8; $i++) { $s += $abc[([int]$md5[2 * $i] + [int]$md5[2 * $i + 1]) % 62] }
  return $s
}

function LeerBytes($con, [int]$n) {
  $buf = New-Object byte[] $n
  $leidos = 0
  while ($leidos -lt $n) {
    $r = $con.Stream.Read($buf, $leidos, $n - $leidos)
    if ($r -le 0) { throw "Se cortó la conexión con la cámara" }
    $leidos += $r
  }
  return , $buf
}

function EnviarDvrip($con, [int]$codigo, $datos) {
  $json = [Text.Encoding]::UTF8.GetBytes(($datos | ConvertTo-Json -Compress -Depth 8))
  $cab = New-Object byte[] 20
  $cab[0] = 0xFF
  [BitConverter]::GetBytes([uint32]$con.Sesion).CopyTo($cab, 4)
  [BitConverter]::GetBytes([uint32]$con.Secuencia).CopyTo($cab, 8)
  [BitConverter]::GetBytes([uint16]$codigo).CopyTo($cab, 14)
  [BitConverter]::GetBytes([uint32]($json.Length + 2)).CopyTo($cab, 16)
  $con.Secuencia++
  [byte[]]$paquete = $cab + $json + [byte[]](0x0A, 0x00)
  $con.Stream.Write($paquete, 0, $paquete.Length)
  # La respuesta a N viene con código N+1 (se ignoran otros avisos de la cámara)
  for ($i = 0; $i -lt 8; $i++) {
    $h = LeerBytes $con 20
    if ($h[0] -ne 0xFF) { throw "La cámara respondió algo que no es su protocolo" }
    $largo = [BitConverter]::ToUInt32($h, 16)
    $cod = [BitConverter]::ToUInt16($h, 14)
    $cuerpo = [byte[]]@()
    if ($largo -gt 0) { $cuerpo = LeerBytes $con ([int]$largo) }
    if ($cod -eq $codigo + 1) {
      $texto = [Text.Encoding]::UTF8.GetString($cuerpo).TrimEnd([char]0, [char]10, [char]13, " ")
      if (-not $texto) { return $null }
      return ($texto | ConvertFrom-Json)
    }
  }
  throw "La cámara no respondió lo esperado"
}

function AbrirCamara([string]$ip, [string]$usuario, [string]$clave, [int]$puerto = $PUERTO_ICSEE) {
  $c = New-Object System.Net.Sockets.TcpClient
  $conecto = $false
  try { $conecto = $c.ConnectAsync($ip, $puerto).Wait(5000) -and $c.Connected } catch {}
  if (-not $conecto) { $c.Close(); throw "No se pudo conectar con la cámara en $ip`:$puerto" }
  $s = $c.GetStream()
  $s.ReadTimeout = 6000
  $s.WriteTimeout = 6000
  $con = @{ Cliente = $c; Stream = $s; Sesion = [uint32]0; Secuencia = [uint32]0 }
  try {
    $r = EnviarDvrip $con 1000 ([ordered]@{ EncryptType = "MD5"; LoginType = "DVRIP-Web"; PassWord = (HashSofia $clave); UserName = $usuario })
    $ret = [int]$r.Ret
    if ($ret -ne 100) {
      switch ($ret) {
        106 { throw "Usuario o contraseña incorrectos" }
        203 { throw "Usuario o contraseña incorrectos" }
        205 { throw "La cámara bloqueó el usuario por intentos fallidos: esperá unos minutos" }
        default { throw "La cámara rechazó el inicio de sesión (código $ret)" }
      }
    }
    $con.Sesion = [Convert]::ToUInt32(([string]$r.SessionID -replace "^0x", ""), 16)
    return $con
  } catch {
    $c.Close()
    throw
  }
}

function PedirCamara($con, [int]$codigo, [string]$nombre, $datos) {
  $m = [ordered]@{ Name = $nombre; SessionID = ("0x{0:X8}" -f $con.Sesion) }
  if ($null -ne $datos) { $m[$nombre] = $datos }
  return EnviarDvrip $con $codigo $m
}

function InfoCamara($con) {
  $r = PedirCamara $con 1020 "SystemInfo" $null
  return $r.SystemInfo
}

function GirarCamara($con, [string]$comando, [int]$preset) {
  $param = [ordered]@{
    AUX = [ordered]@{ Number = 0; Status = "On" }; Channel = 0; MenuOpts = "Enter"
    POINT = [ordered]@{ bottom = 0; left = 0; right = 0; top = 0 }
    Pattern = "SetBegin"; Preset = $preset; Step = 5; Tour = 0
  }
  [void](PedirCamara $con 1400 "OPPTZControl" ([ordered]@{ Command = $comando; Parameter = $param }))
}

# Gira un poco a la izquierda y vuelve: así se ve cuál de las cámaras es
function SacudirCamara($con) {
  GirarCamara $con "DirectionLeft" 65535
  Start-Sleep -Milliseconds 1500
  GirarCamara $con "DirectionLeft" -1
  Start-Sleep -Milliseconds 500
  GirarCamara $con "DirectionRight" 65535
  Start-Sleep -Milliseconds 1500
  GirarCamara $con "DirectionRight" -1
}

function CerrarCamara($con) {
  if ($con) { try { $con.Cliente.Close() } catch {} }
}

# =====================================================================================================
# Panel de GuardiEl (opcional): usa la misma API que la app
# =====================================================================================================
$script:Api = @{ Base = "https://$Servidor"; Token = $null; Refresh = $null }

function LlamarApi([string]$metodo, [string]$ruta, $cuerpo = $null) {
  for ($intento = 0; $intento -lt 2; $intento++) {
    $headers = @{ Accept = "application/json" }
    if ($script:Api.Token) { $headers["Authorization"] = "Bearer $($script:Api.Token)" }
    $params = @{ Method = $metodo; Uri = "$($script:Api.Base)$ruta"; Headers = $headers; TimeoutSec = 90; UseBasicParsing = $true }
    if ($null -ne $cuerpo) {
      $params["ContentType"] = "application/json; charset=utf-8"
      $params["Body"] = [Text.Encoding]::UTF8.GetBytes(($cuerpo | ConvertTo-Json -Compress -Depth 8))
    }
    try {
      return Invoke-RestMethod @params
    } catch {
      $err = $_
      $status = 0
      try { $status = [int]$err.Exception.Response.StatusCode } catch {}
      # El acceso dura 15 minutos: se renueva solo una vez y se reintenta
      if ($status -eq 401 -and $intento -eq 0 -and $script:Api.Refresh -and $ruta -notlike "/auth/*") {
        if (RenovarSesion) { continue }
      }
      # El mensaje claro del servidor viene en el cuerpo de la respuesta ({"mensaje": "..."})
      $mensaje = $null
      try { if ($err.ErrorDetails -and $err.ErrorDetails.Message) { $mensaje = ($err.ErrorDetails.Message | ConvertFrom-Json).mensaje } } catch {}
      if (-not $mensaje) {
        try {
          $lector = New-Object System.IO.StreamReader($err.Exception.Response.GetResponseStream(), [Text.Encoding]::UTF8)
          $mensaje = ($lector.ReadToEnd() | ConvertFrom-Json).mensaje
        } catch {}
      }
      if (-not $mensaje) { $mensaje = $err.Exception.Message }
      throw $mensaje
    }
  }
}

function IniciarSesionPanel([string]$email, [string]$clave) {
  $script:Api.Token = $null
  $r = LlamarApi "POST" "/auth/login" @{ email = $email; password = $clave }
  if ($r.usuario.rol -ne "ADMIN") { throw "Ese usuario no es administrador" }
  $script:Api.Token = $r.accessToken
  $script:Api.Refresh = $r.refreshToken
  return $r.usuario
}

function RenovarSesion {
  try {
    $r = LlamarApi "POST" "/auth/refresh" @{ refreshToken = $script:Api.Refresh }
    $script:Api.Token = $r.accessToken
    $script:Api.Refresh = $r.refreshToken
    return $true
  } catch { return $false }
}

function CerrarSesionPanel {
  if (-not $script:Api.Refresh) { return }
  try { [void](LlamarApi "POST" "/auth/logout" @{ refreshToken = $script:Api.Refresh; pushToken = $null }) } catch {}
  $script:Api.Token = $null
  $script:Api.Refresh = $null
}

function TextoCasa($c) {
  if ($c.nombre) { return $c.nombre }
  $partes = @($c.calle, $c.numero) | Where-Object { $_ }
  $t = ($partes -join " ")
  if ($c.barrio) { $t = "$t ($($c.barrio))" }
  if (-not $t) { $t = $c.codigo }
  return $t
}

function ElegirCasa {
  while ($true) {
    $q = Preguntar "Buscá la casa (nombre, calle, barrio o apellido del dueño)"
    if (-not $q) { continue }
    # PowerShell 5 devuelve la lista como un solo objeto: se "desarma" para contarla bien
    $casas = @(LlamarApi "GET" "/api/admin/casas?q=$([uri]::EscapeDataString($q))" | ForEach-Object { $_ })
    if (-not $casas.Count) { Aviso "No encontré ninguna casa con '$q'. Probá con otra palabra."; continue }
    $i = 1
    foreach ($c in ($casas | Select-Object -First 15)) {
      $duenos = @($c.miembros | Where-Object { $_.rol -eq "DUENO" } | ForEach-Object { "$($_.nombre) $($_.apellido)" })
      Info ("  {0}) {1}  -  {2}" -f $i, (TextoCasa $c), ($duenos -join ", "))
      $i++
    }
    $n = Preguntar "Número de la casa (Enter para buscar de nuevo)"
    if ($n -match "^\d+$" -and [int]$n -ge 1 -and [int]$n -le [Math]::Min(15, $casas.Count)) { return $casas[[int]$n - 1] }
  }
}

# =====================================================================================================
# Reporte (archivo HTML en el Escritorio)
# =====================================================================================================
function EscHtml([string]$t) { return [System.Net.WebUtility]::HtmlEncode([string]$t) }

function MacEnCasilleros([string]$mac) {
  if (-not $mac) { return "(no se pudo leer)" }
  return ($mac.Split(":") -join " : ")
}

function ArmarReporte($estado) {
  $r = $estado.Internet
  $vps = $r.ServidorIp
  if (-not $vps) { $vps = "IP-DEL-SERVIDOR" }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append(@"
<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Cámaras - $(EscHtml $estado.NombreCasa)</title>
<style>
body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#16202b;max-width:1000px}
h1{color:#1557C0;margin-bottom:4px}h2{color:#0B3D91;border-bottom:2px solid #D9E6FF;padding-bottom:4px;margin-top:32px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #c9d4e3;padding:6px 8px;text-align:left;font-size:14px}
th{background:#EEF3FB}.ok{color:#2E7D32;font-weight:600}.mal{color:#D32F2F;font-weight:600}.aviso{color:#EF6C00;font-weight:600}
code{background:#F2F5FA;padding:1px 4px;border-radius:3px}.chico{color:#5b6b7c;font-size:13px}
@media print{body{margin:0}}
</style></head><body>
<h1>Instalación de cámaras</h1>
<div class="chico">$(EscHtml $estado.NombreCasa) · $(EscHtml (Get-Date -Format "dd/MM/yyyy HH:mm"))</div>
<h2>Internet de la casa</h2>
<table>
<tr><th>IP pública de la casa</th><td>$(EscHtml $r.Publica)</td></tr>
<tr><th>CGNAT</th><td>
"@)
  switch ($r.Cgnat) {
    "no" { [void]$sb.Append('<span class="ok">No: se pueden abrir puertos</span>') }
    "si" { [void]$sb.Append('<span class="mal">Sí: en esta casa NO se pueden abrir puertos (pedir IP pública a Antel)</span>') }
    "posible" { [void]$sb.Append('<span class="aviso">Posible: confirmalo con "Probar conexión" al final</span>') }
    default { [void]$sb.Append('<span class="aviso">No se pudo comprobar</span>') }
  }
  [void]$sb.Append(@"
</td></tr>
<tr><th>IP del servidor (va en "Dirección IP WAN Host")</th><td><code>$(EscHtml $vps)</code></td></tr>
</table>

<h2>1. Router de Antel → Restricción de DHCP (IP fija)</h2>
<p class="chico">Crear nuevo → completar → Aplicar. Después reiniciar cada cámara (desenchufar 10 segundos).</p>
<table><tr><th>Nombre</th><th>Dirección MAC</th><th>Dirección IP</th></tr>
"@)
  foreach ($c in $estado.Lista) {
    [void]$sb.Append("<tr><td>$(EscHtml $c.Nombre)</td><td><code>$(EscHtml (MacEnCasilleros $c.Mac))</code></td><td><code>$(EscHtml $c.IpFija)</code></td></tr>")
  }
  [void]$sb.Append(@"
</table>

<h2>2. Router de Antel → Reenvío de puertos</h2>
<p class="chico">Crear nuevo → completar → marcar Encendido → Aplicar. Conexión WAN: Auto.</p>
<table><tr><th>Nombre</th><th>Protocolo</th><th>Dirección IP WAN Host</th><th>LAN Host</th><th>Puerto WAN</th><th>Puerto de LAN Host</th></tr>
"@)
  foreach ($c in $estado.Lista) {
    [void]$sb.Append("<tr><td>$(EscHtml $c.Nombre)</td><td>TCP</td><td><code>$(EscHtml $vps) ~ $(EscHtml $vps)</code></td><td><code>$(EscHtml $c.IpFija)</code></td><td><code>$($c.PuertoRouter) ~ $($c.PuertoRouter)</code></td><td><code>$PUERTO_ICSEE ~ $PUERTO_ICSEE</code></td></tr>")
  }
  [void]$sb.Append(@"
</table>

<h2>3. Panel admin → Casa → Cámaras → Agregar cámara</h2>
<table><tr><th>Nombre</th><th>Marca</th><th>IP de la cámara</th><th>Usuario</th><th>Puerto en la cámara</th><th>Puerto en el router</th><th>Modelo</th><th>En el panel</th></tr>
"@)
  foreach ($c in $estado.Lista) {
    $panel = '<span class="chico">cargar a mano</span>'
    if ($c.EstadoPanel) { $panel = $c.EstadoPanel }
    [void]$sb.Append("<tr><td>$(EscHtml $c.Nombre)</td><td>Testigo / ICSee</td><td><code>$(EscHtml $c.IpFija)</code></td><td><code>$(EscHtml $c.Usuario)</code></td><td><code>$PUERTO_ICSEE</code></td><td><code>$($c.PuertoRouter)</code></td><td>$(EscHtml $c.Modelo)</td><td>$panel</td></tr>")
  }
  [void]$sb.Append('</table><p class="chico">La contraseña de cada cámara no se guarda en este reporte.</p>')

  if ($estado.Verificacion) {
    [void]$sb.Append('<h2>4. Verificación</h2><table><tr><th>Cámara</th><th>IP fija</th><th>Desde el servidor</th></tr>')
    foreach ($c in $estado.Lista) {
      [void]$sb.Append("<tr><td>$(EscHtml $c.Nombre)</td><td>$($c.VerifLocal)</td><td>$($c.VerifServidor)</td></tr>")
    }
    [void]$sb.Append("</table>")
  }
  [void]$sb.Append("</body></html>")
  return $sb.ToString()
}

function GuardarReporte($estado) {
  $escritorio = [Environment]::GetFolderPath("Desktop")
  $nombre = ($estado.NombreCasa -replace '[\\/:*?"<>|]', "" -replace "\s+", "-")
  if (-not $nombre) { $nombre = "casa" }
  $archivo = Join-Path $escritorio ("camaras-{0}-{1}.html" -f $nombre, (Get-Date -Format "yyyy-MM-dd"))
  [IO.File]::WriteAllText($archivo, (ArmarReporte $estado), (New-Object System.Text.UTF8Encoding $true))
  return $archivo
}

# =====================================================================================================
# Verificación final
# =====================================================================================================
function VerificarLocal($c) {
  $t = New-Object System.Net.Sockets.TcpClient
  $responde = $false
  try { $responde = $t.ConnectAsync($c.IpFija, $PUERTO_ICSEE).Wait(3000) -and $t.Connected } catch {}
  $t.Close()
  if ($responde) {
    $mac = FormatearMac ((Get-NetNeighbor -IPAddress $c.IpFija -ErrorAction SilentlyContinue | Select-Object -First 1).LinkLayerAddress)
    if ($c.Mac -and $mac -and $mac -ne $c.Mac) { return @{ Ok = $false; Texto = "En $($c.IpFija) hay OTRA cámara (MAC $mac)" } }
    return @{ Ok = $true; Texto = "Está en $($c.IpFija)" }
  }
  $t2 = New-Object System.Net.Sockets.TcpClient
  $enVieja = $false
  try { $enVieja = $t2.ConnectAsync($c.IpActual, $PUERTO_ICSEE).Wait(2000) -and $t2.Connected } catch {}
  $t2.Close()
  if ($enVieja -and $c.IpActual -ne $c.IpFija) { return @{ Ok = $false; Texto = "Sigue en $($c.IpActual): revisá la Restricción de DHCP y reiniciala" } }
  return @{ Ok = $false; Texto = "No responde en $($c.IpFija)" }
}

function VerificarServidor($c, $casaId) {
  if (-not $c.IdPanel) { return @{ Texto = "—"; Html = '<span class="chico">no se cargó en el panel</span>' } }
  try {
    $r = LlamarApi "POST" "/api/camaras/admin/probar" ([ordered]@{
        nombre = $c.Nombre; marca = "ICSEE_DVRIP"; ipLocal = $c.IpFija; usuario = $c.Usuario
        puertoRtsp = $PUERTO_ICSEE; puertoRtspExterno = $c.PuertoRouter; tienePtz = $true
        casaId = $casaId; camaraId = $c.IdPanel
      })
    $partes = @()
    $todoOk = $true
    foreach ($par in @(@("Conexión", $r.video), @("Giro", $r.control), @("Imagen", $r.imagen))) {
      if ($null -eq $par[1]) { continue }
      if (-not $par[1].ok) { $todoOk = $false }
      $partes += "$($par[0]): $($par[1].mensaje)"
    }
    $txt = ($partes -join " | ")
    if ($todoOk) { return @{ Ok = $true; Texto = $txt; Html = "<span class=`"ok`">$(EscHtml $txt)</span>" } }
    return @{ Ok = $false; Texto = $txt; Html = "<span class=`"mal`">$(EscHtml $txt)</span>" }
  } catch {
    return @{ Ok = $false; Texto = "Error: $_"; Html = "<span class=`"mal`">$(EscHtml "Error: $_")</span>" }
  }
}

# =====================================================================================================
# Programa principal
# =====================================================================================================
function Principal {
  Titulo "GuardiEl - Instalación de cámaras"
  Info "Esta PC tiene que estar conectada al WiFi del cliente, el mismo de las cámaras."

  # ---- 1. Red e internet --------------------------------------------------------------------------
  Titulo "1. Red e internet de la casa"
  $red = ObtenerRedLocal
  Info "PC: $($red.IpPc)   Router: $($red.Router)   ($($red.Adaptador))"
  Info "Revisando internet..."
  $internet = RevisarInternet
  if ($internet.Publica) { Ok "IP pública de la casa: $($internet.Publica)" } else { Aviso "No se pudo averiguar la IP pública (¿hay internet?)" }
  switch ($internet.Cgnat) {
    "no" { Ok "Sin CGNAT: se pueden abrir puertos en el router" }
    "si" { Mal "La casa tiene CGNAT: NO se pueden abrir puertos. Hay que pedirle a Antel una IP pública." }
    "posible" { Aviso "Puede haber CGNAT (no es seguro). Se confirma con la prueba del final." }
    default { Aviso "No se pudo comprobar si hay CGNAT." }
  }
  if ($internet.ServidorIp) { Ok "IP del servidor ($Servidor): $($internet.ServidorIp)" } else { Aviso "No se pudo averiguar la IP del servidor $Servidor" }

  # ---- 2. Cámaras ---------------------------------------------------------------------------------
  Titulo "2. Buscando cámaras en la red (unos segundos)..."
  $busqueda = BuscarCamaras $red.Base
  $icsee = @($busqueda.Camaras)
  if (-not $icsee.Count) {
    Mal "No encontré cámaras. Revisá que estén enchufadas y conectadas a ESTE WiFi (en ICSee tienen que verse en línea)."
    return
  }
  $i = 1
  foreach ($c in $icsee) {
    if ($c.Contesta) { Ok ("Cámara {0}: IP {1}   MAC {2}" -f $i, $c.Ip, $c.Mac) }
    else { Aviso ("Cámara {0}: IP {1}   MAC {2}   - NO CONTESTA (hay que reiniciarla, ver abajo)" -f $i, $c.Ip, $c.Mac) }
    $i++
  }
  if (@($icsee | Where-Object { -not $_.Contesta }).Count) {
    Write-Host ""
    Aviso "Las cámaras que no contestan están en la red pero ignoran a esta PC (se protegen si las"
    Aviso "probaron mucho). Desenchufalas 10 segundos, esperá 1 minuto a que prendan y seguí."
  }
  if ($SoloBuscar) { return }

  # ---- 3. Panel (opcional) -------------------------------------------------------------------------
  Titulo "3. Panel de GuardiEl (opcional)"
  $usarPanel = PreguntarSiNo "¿Querés que cargue las cámaras en el panel automáticamente?" $false
  $casa = $null
  $existentes = @()
  if ($usarPanel) {
    while ($true) {
      $email = Preguntar "Email de administrador"
      $clavePanel = LeerClave "Contraseña"
      try { $u = IniciarSesionPanel $email $clavePanel; Ok "Sesión iniciada: $($u.nombre) $($u.apellido)"; break }
      catch { Mal "$_"; if (-not (PreguntarSiNo "¿Probar de nuevo?" $true)) { $usarPanel = $false; break } }
      finally { $clavePanel = $null }
    }
  }
  if ($usarPanel) {
    $casa = ElegirCasa
    Ok "Casa elegida: $(TextoCasa $casa)"
    $datosCasa = LlamarApi "GET" "/api/camaras/admin/casa/$($casa.id)"
    $existentes = @($datosCasa.camaras | ForEach-Object { $_ })
    if ($existentes.Count) {
      Info "Esta casa ya tiene $($existentes.Count) cámara(s) cargada(s):"
      foreach ($e in $existentes) { Info ("   - {0}  ({1}, puerto router {2})" -f $e.nombre, $e.ipLocal, $e.puertoRtspExterno) }
    }
    if (-not $datosCasa.videoDisponible) { Aviso "El servidor todavía no tiene go2rtc: el video no va a andar hasta configurarlo (el giro sí)." }
  }
  $nombreCasa = "casa"
  if ($casa) { $nombreCasa = TextoCasa $casa } else { $nombreCasa = Preguntar "Nombre para el reporte (ej. Casa Pérez)" "casa" }

  # ---- 4. Datos de cada cámara --------------------------------------------------------------------
  Titulo "4. Datos de cada cámara"
  Info "En ICSee: cámara -> ruedita de configuración -> Acerca del dispositivo:"
  Info "  Usuario = 'Nombre de inicio de sesión del dispositivo' (tocá el ojito)   Contraseña = 'Contraseña del dispositivo'"
  Info "Dejá el usuario vacío para saltear una cámara."
  $lista = @()
  $n = 1
  foreach ($cam in $icsee) {
    Write-Host ""
    Write-Host ("  --- Cámara {0} de {1}  (IP {2}, MAC {3}) ---" -f $n, $icsee.Count, $cam.Ip, $cam.Mac) -ForegroundColor Cyan
    $datos = $null
    # Si no contestaba, se espera a que la reinicies antes de pedir los datos
    $saltear = $false
    while (-not (CamaraContesta $cam.Ip)) {
      Aviso "Esta cámara no contesta. Desenchufala 10 segundos, enchufala y esperá ~1 minuto."
      $r = Preguntar "Enter para volver a probar, o escribí S para saltearla"
      if ($r -match "^[sS]") { $saltear = $true; break }
    }
    if ($saltear) { Aviso "Salteada."; $n++; continue }
    while ($true) {
      $usuario = Preguntar "Usuario de ICSee"
      if (-not $usuario) { Aviso "Salteada."; break }
      $clave = LeerClave "Contraseña de ICSee"
      $con = $null
      try {
        $con = AbrirCamara $cam.Ip $usuario $clave
        $info = InfoCamara $con
        Ok "Usuario y contraseña correctos. Modelo: $($info.HardWare)"
        if (PreguntarSiNo "¿La hago girar un poco para que veas cuál es?" $true) {
          Info "Mirá las cámaras: va a girar a la izquierda y volver..."
          try { SacudirCamara $con } catch { Aviso "No se pudo girar: $_" }
        }
        $nombre = Preguntar "Nombre para esta cámara (ej. Comedor, Patio, Frente)" "Cámara $n"
        $datos = [pscustomobject]@{
          Nombre = $nombre; Usuario = $usuario; Clave = $clave; Mac = $cam.Mac; IpActual = $cam.Ip
          Modelo = [string]$info.HardWare; IpFija = $null; PuertoRouter = $null; IdPanel = $null; EstadoPanel = $null
          VerifLocal = $null; VerifServidor = $null
        }
        break
      } catch {
        Mal "$_"
        if ("$_" -like "*bloqueó*") { Aviso "Esperá unos minutos antes de volver a probar con esta cámara." }
        if (-not (PreguntarSiNo "¿Probar de nuevo con esta cámara?" $true)) { break }
      } finally {
        CerrarCamara $con
      }
    }
    if ($datos) { $lista += $datos }
    $n++
  }
  if (-not $lista.Count) { Mal "No quedó ninguna cámara para configurar."; return }

  # ---- 5. IP fijas y puertos ------------------------------------------------------------------------
  Titulo "5. IP fijas y puertos del router"
  $ipsUsadas = @{}
  foreach ($k in $busqueda.Ocupadas.Keys) { $ipsUsadas[$k] = $true }
  foreach ($e in $existentes) { if ($e.ipLocal) { $ipsUsadas[$e.ipLocal] = $true } }
  $puertosUsados = @{}
  foreach ($e in $existentes) {
    if ($e.puertoRtspExterno) { $puertosUsados[[int]$e.puertoRtspExterno] = $true }
    if ($e.puertoOnvifExterno) { $puertosUsados[[int]$e.puertoOnvifExterno] = $true }
  }
  $siguienteIp = $PRIMERA_IP_FIJA
  $siguientePuerto = $PRIMER_PUERTO_ROUTER
  foreach ($c in $lista) {
    $ultimo = [int]$c.IpActual.Split(".")[3]
    $yaCargada = @($existentes | Where-Object { $_.ipLocal -eq $c.IpActual }).Count -gt 0
    if ($ultimo -ge $PRIMERA_IP_FIJA -and $ultimo -le 99 -and -not $yaCargada) {
      # Ya está en el rango de IP fijas: se deja donde está
      $c.IpFija = $c.IpActual
    } else {
      while ($siguienteIp -le 99 -and $ipsUsadas.ContainsKey("$($red.Base).$siguienteIp")) { $siguienteIp++ }
      if ($siguienteIp -gt 99) { throw "No hay IP libres entre .$PRIMERA_IP_FIJA y .99" }
      $c.IpFija = "$($red.Base).$siguienteIp"
    }
    $ipsUsadas[$c.IpFija] = $true
    while ($puertosUsados.ContainsKey($siguientePuerto)) { $siguientePuerto++ }
    $c.PuertoRouter = $siguientePuerto
    $puertosUsados[$siguientePuerto] = $true
  }
  foreach ($c in $lista) {
    Info ("{0,-14} IP fija {1,-15} puerto router {2}   (MAC {3})" -f $c.Nombre, $c.IpFija, $c.PuertoRouter, $c.Mac)
  }

  $estado = [pscustomobject]@{ NombreCasa = $nombreCasa; Internet = $internet; Lista = $lista; Verificacion = $false }

  # ---- 6. Cargar en el panel ------------------------------------------------------------------------
  if ($usarPanel) {
    Titulo "6. Cargando las cámaras en el panel"
    foreach ($c in $lista) {
      try {
        $r = LlamarApi "POST" "/api/camaras/admin/casa/$($casa.id)" ([ordered]@{
            nombre = $c.Nombre; marca = "ICSEE_DVRIP"; ipLocal = $c.IpFija; usuario = $c.Usuario; password = $c.Clave
            puertoRtsp = $PUERTO_ICSEE; puertoRtspExterno = $c.PuertoRouter; tienePtz = $true
          })
        $c.IdPanel = $r.id
        $c.EstadoPanel = '<span class="ok">Cargada automáticamente</span>'
        Ok "$($c.Nombre): cargada en el panel"
      } catch {
        $c.EstadoPanel = "<span class=`"mal`">$(EscHtml "No se cargó: $_")</span>"
        Mal "$($c.Nombre): no se pudo cargar - $_"
      }
    }
  }
  foreach ($c in $lista) { $c.Clave = $null }  # ya no hace falta

  # ---- 7. Reporte y router --------------------------------------------------------------------------
  $archivo = GuardarReporte $estado
  Titulo "7. Configurá el router de Antel"
  $vps = $internet.ServidorIp
  if (-not $vps) { $vps = "IP-DEL-SERVIDOR" }
  Info "Entrá al router (http://$($red.Router)) y cargá lo siguiente:"
  Write-Host ""
  Write-Host "  A) Restricción de DHCP  (Crear nuevo -> Aplicar)" -ForegroundColor Cyan
  foreach ($c in $lista) { Info ("     {0,-14} MAC {1,-17}  IP {2}" -f $c.Nombre, $c.Mac, $c.IpFija) }
  Write-Host ""
  Write-Host "  B) Reenvío de puertos  (Crear nuevo -> Encendido -> Aplicar)" -ForegroundColor Cyan
  foreach ($c in $lista) {
    Info ("     {0,-14} TCP  WAN Host {1} ~ {1}  LAN Host {2}  Puerto WAN {3} ~ {3}  Puerto LAN {4} ~ {4}" -f $c.Nombre, $vps, $c.IpFija, $c.PuertoRouter, $PUERTO_ICSEE)
  }
  Write-Host ""
  Info "C) Reiniciá cada cámara (desenchufar 10 segundos y enchufar)."
  if (-not $usarPanel) { Info "D) Cargá cada cámara en el panel admin con los datos del reporte." }
  Write-Host ""
  Ok "Todo esto quedó en el reporte: $archivo"
  try { Start-Process $archivo } catch {}

  # ---- 8. Verificación ------------------------------------------------------------------------------
  Titulo "8. Verificación"
  while (PreguntarSiNo "¿Ya configuraste el router y reiniciaste las cámaras? ¿Verifico ahora?" $true) {
    Info "Verificando (esperá a que las cámaras terminen de prender, ~1 minuto)..."
    foreach ($c in $lista) {
      $l = VerificarLocal $c
      if ($l.Ok) { Ok "$($c.Nombre): $($l.Texto)"; $c.VerifLocal = "<span class=`"ok`">$(EscHtml $l.Texto)</span>" }
      else { Mal "$($c.Nombre): $($l.Texto)"; $c.VerifLocal = "<span class=`"mal`">$(EscHtml $l.Texto)</span>" }
      if ($usarPanel) {
        $s = VerificarServidor $c $casa.id
        if ($s.Ok) { Ok "   Desde el servidor: $($s.Texto)" } elseif ($c.IdPanel) { Mal "   Desde el servidor: $($s.Texto)" }
        $c.VerifServidor = $s.Html
      } else {
        $c.VerifServidor = '<span class="chico">usá "Probar conexión" en el panel</span>'
      }
    }
    $estado.Verificacion = $true
    $archivo = GuardarReporte $estado
    Info "Reporte actualizado: $archivo"
    if (-not (PreguntarSiNo "¿Volver a verificar?" $false)) { break }
  }
  if ($usarPanel) { CerrarSesionPanel }
  Titulo "Listo"
}

# Se puede cargar con ". .\instalar-camaras.ps1" para probar funciones sueltas sin ejecutar el programa
if ($MyInvocation.InvocationName -ne ".") {
  try {
    Principal
  } catch {
    Mal "Error: $_"
  } finally {
    CerrarSesionPanel
    Write-Host ""
    [void](Read-Host "  Apretá Enter para cerrar")
  }
}
