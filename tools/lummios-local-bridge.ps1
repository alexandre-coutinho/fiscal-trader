param(
    [Parameter(Mandatory = $true)]
    [string]$LaunchUri
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$AllowedOrigin = "https://alexandre-coutinho.github.io"
$Listener = $null
$Completed = $false

function Send-BridgeResponse {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [int]$Status,
        [string]$Body,
        [string]$Origin
    )
    $reason = switch ($Status) {
        200 { "OK" }
        204 { "No Content" }
        400 { "Bad Request" }
        403 { "Forbidden" }
        404 { "Not Found" }
        405 { "Method Not Allowed" }
        413 { "Payload Too Large" }
        500 { "Internal Server Error" }
        default { "Error" }
    }
    $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $crlf = [string][char]13 + [char]10
    $headers = "HTTP/1.1 $Status $reason" + $crlf
    $headers += "Content-Type: application/json; charset=utf-8" + $crlf
    $headers += "Content-Length: $($bodyBytes.Length)" + $crlf
    $headers += "Connection: close" + $crlf + "Cache-Control: no-store" + $crlf
    if ($Origin -eq $AllowedOrigin) {
        $headers += "Access-Control-Allow-Origin: $AllowedOrigin" + $crlf
        $headers += "Access-Control-Allow-Methods: GET, POST, OPTIONS" + $crlf
        $headers += "Access-Control-Allow-Headers: Content-Type, X-Fiscal-Token" + $crlf
        $headers += "Access-Control-Max-Age: 60" + $crlf + "Vary: Origin" + $crlf
    }
    $headers += $crlf
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headers)
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($bodyBytes.Length -gt 0) {
        $Stream.Write($bodyBytes, 0, $bodyBytes.Length)
    }
    $Stream.Flush()
}

function Read-BridgeRequest {
    param([System.Net.Sockets.NetworkStream]$Stream)
    $headerBytes = New-Object "System.Collections.Generic.List[byte]"
    $done = $false
    while (-not $done -and $headerBytes.Count -lt 16384) {
        $next = $Stream.ReadByte()
        if ($next -lt 0) { throw "Conexão encerrada antes dos cabeçalhos HTTP." }
        $headerBytes.Add([byte]$next)
        $count = $headerBytes.Count
        if ($count -ge 4 -and
            $headerBytes[$count - 4] -eq 13 -and
            $headerBytes[$count - 3] -eq 10 -and
            $headerBytes[$count - 2] -eq 13 -and
            $headerBytes[$count - 1] -eq 10) {
            $done = $true
        }
    }
    if (-not $done) { throw "Cabeçalhos HTTP inválidos ou muito grandes." }

    $crlf = [string][char]13 + [char]10
    $lines = [System.Text.Encoding]::ASCII.GetString($headerBytes.ToArray()).Split($crlf)
    $requestParts = $lines[0].Split(" ", [System.StringSplitOptions]::RemoveEmptyEntries)
    if ($requestParts.Count -lt 2) { throw "Linha de requisição inválida." }
    $requestHeaders = @{}
    foreach ($line in $lines | Select-Object -Skip 1) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $separator = $line.IndexOf(":")
        if ($separator -gt 0) {
            $requestHeaders[$line.Substring(0, $separator).Trim().ToLowerInvariant()] = $line.Substring($separator + 1).Trim()
        }
    }
    $length = 0
    if ($requestHeaders.ContainsKey("content-length")) {
        if (-not [int]::TryParse($requestHeaders["content-length"], [ref]$length)) { throw "Content-Length inválido." }
    }
    if ($length -gt 65536) { throw "Corpo da requisição excede o limite." }
    $body = ""
    if ($length -gt 0) {
        $bodyBytes = New-Object byte[] $length
        $offset = 0
        while ($offset -lt $length) {
            $read = $Stream.Read($bodyBytes, $offset, $length - $offset)
            if ($read -le 0) { throw "Corpo HTTP incompleto." }
            $offset += $read
        }
        $body = [System.Text.Encoding]::UTF8.GetString($bodyBytes)
    }
    return [pscustomobject]@{
        Method = $requestParts[0].ToUpperInvariant()
        Path = $requestParts[1].Split("?")[0]
        Headers = $requestHeaders
        Body = $body
    }
}

try {
    $uri = [Uri]$LaunchUri
    if ($uri.Scheme -ne "fiscaltrader" -or $uri.Host -ne "lummios") {
        throw "Protocolo de inicialização inválido."
    }
    $query = @{}
    foreach ($part in $uri.Query.TrimStart("?").Split("&")) {
        if ([string]::IsNullOrWhiteSpace($part)) { continue }
        $pair = $part.Split("=", 2)
        $key = [Uri]::UnescapeDataString($pair[0])
        $value = if ($pair.Count -gt 1) { [Uri]::UnescapeDataString($pair[1]) } else { "" }
        $query[$key] = $value
    }
    $port = 0
    if (-not [int]::TryParse([string]$query["port"], [ref]$port) -or $port -lt 42000 -or $port -gt 60000) {
        throw "Porta local inválida."
    }
    $token = [string]$query["token"]
    if ($token -notmatch "^[a-f0-9]{32}$") { throw "Token local inválido." }

    $Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
    $Listener.Start()
    Write-Host ""
    Write-Host "Fiscal Trader - Ponte local Lummios" -ForegroundColor Cyan
    Write-Host "Aguardando a página Sinais em 127.0.0.1:$port ..."
    Write-Host "A chave da API será recebida somente da página e não será gravada."
    $deadline = [DateTime]::UtcNow.AddMinutes(4)

    while (-not $Completed -and [DateTime]::UtcNow -lt $deadline) {
        if (-not $Listener.Pending()) {
            Start-Sleep -Milliseconds 100
            continue
        }
        $client = $null
        $stream = $null
        $origin = ""
        $client = $Listener.AcceptTcpClient()
        try {
            $client.ReceiveTimeout = 15000
            $stream = $client.GetStream()
            $request = Read-BridgeRequest -Stream $stream
            $origin = [string]$request.Headers["origin"]
            $hostHeader = [string]$request.Headers["host"]
            if ($hostHeader -ne "127.0.0.1:$port" -or $origin -ne $AllowedOrigin) {
                Send-BridgeResponse -Stream $stream -Status 403 -Body '{"error":"Origem não autorizada."}' -Origin ""
                continue
            }

            if ($request.Method -eq "OPTIONS") {
                Send-BridgeResponse -Stream $stream -Status 204 -Body "" -Origin $origin
                continue
            }
            if ([string]$request.Headers["x-fiscal-token"] -ne $token) {
                Send-BridgeResponse -Stream $stream -Status 403 -Body '{"error":"Token local inválido."}' -Origin $origin
                continue
            }
            if ($request.Method -eq "GET" -and $request.Path -eq "/health") {
                Send-BridgeResponse -Stream $stream -Status 200 -Body '{"ready":true}' -Origin $origin
                continue
            }
            if ($request.Method -ne "POST" -or $request.Path -ne "/run") {
                Send-BridgeResponse -Stream $stream -Status 404 -Body '{"error":"Rota não encontrada."}' -Origin $origin
                continue
            }

            $payload = $request.Body | ConvertFrom-Json
            $apiKeyText = [string]$payload.apiKey
            $tickers = @($payload.tickers | ForEach-Object { ([string]$_).Trim().ToUpperInvariant() } | Where-Object { $_ -match "^[A-Z0-9]{4,6}$" } | Sort-Object -Unique)
            if ([string]::IsNullOrWhiteSpace($apiKeyText) -or $apiKeyText.Length -gt 2048 -or $tickers.Count -lt 1 -or $tickers.Count -gt 150) {
                throw "Chave ou lista de tickers inválida."
            }

            Write-Host ""
            Write-Host ("Consultando dados Lummios para " + $tickers.Count + " ativo(s)...") -ForegroundColor Cyan
            $secureKey = ConvertTo-SecureString -String $apiKeyText -AsPlainText -Force
            $apiKeyText = $null
            $request.Body = $null
            $payload = $null
            $OutputPath = Join-Path $env:TEMP ("FiscalTrader-Lummios-PL-" + $token + ".json")
            $exporter = Join-Path $PSScriptRoot "lummios-pl-export.ps1"
            & $exporter -Tickers $tickers -OutputPath $OutputPath -SecureApiKey $secureKey
            $secureKey = $null

            if (-not (Test-Path -LiteralPath $OutputPath -PathType Leaf)) {
                throw "O script não gerou o JSON esperado."
            }
            $json = [System.IO.File]::ReadAllText($OutputPath, [System.Text.Encoding]::UTF8)
            $check = $json | ConvertFrom-Json
            if ($check.schema_version -ne 1 -or $check.source -ne "Lummios" -or $null -eq $check.tickers) {
                throw "O arquivo gerado não passou na validação."
            }
            Send-BridgeResponse -Stream $stream -Status 200 -Body $json -Origin $origin
            $Completed = $true
            Write-Host ""
            Write-Host "JSON gerado e entregue à página Sinais." -ForegroundColor Green
            Write-Host "A chave da API não foi gravada no arquivo."
        }
        catch {
            $message = $_.Exception.Message
            if ($message -match "Chave ou lista|Token local|Origem não autorizada|Cabeçalhos HTTP|Content-Length|Corpo HTTP|Conexão encerrada") {
                $message = "Requisição inválida ou não autorizada."
            }
            try {
                if ($null -ne $stream) {
                    Send-BridgeResponse -Stream $stream -Status 500 -Body (@{ error = $message } | ConvertTo-Json -Compress) -Origin $origin
                }
            }
            catch { }
            Write-Host ("Falha na ponte: " + $message) -ForegroundColor Red
        }
        finally {
            if ($null -ne $client) { $client.Dispose() }
        }
    }
    if (-not $Completed) {
        Write-Host "Tempo limite da ponte local atingido." -ForegroundColor Yellow
    }
}
catch {
    Write-Host ("Não foi possível iniciar a ponte local: " + $_.Exception.Message) -ForegroundColor Red
}
finally {
    if ($null -ne $Listener) {
        try { $Listener.Stop() } catch { }
    }
    Write-Host ""
    Write-Host "Ponte local encerrada. Esta janela do PowerShell pode ser fechada." -ForegroundColor DarkGray
}