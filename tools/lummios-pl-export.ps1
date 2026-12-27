[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string[]]$Tickers,
    [string]$OutputPath = (Join-Path $env:TEMP "FiscalTrader-Lummios-PL.json"),
    [System.Security.SecureString]$SecureApiKey
)

$ErrorActionPreference = "Stop"
$BaseUrl = "https://developers.lummios.com.br"
$TickerList = @(
    $Tickers |
        ForEach-Object { $_ -split "[,;\s]+" } |
        ForEach-Object { $_.Trim().ToUpperInvariant() } |
        Where-Object { $_ -match "^[A-Z0-9]{4,6}$" } |
        Sort-Object -Unique
)

if ($TickerList.Count -eq 0) {
    throw "Informe ao menos um ticker B3 válido em -Tickers."
}

$SecureKey = $SecureApiKey
if ($null -eq $SecureKey) {
    $SecureKey = Read-Host -Prompt "Chave API Lummios (não será salva)" -AsSecureString
}
$KeyPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureKey)
$ApiKey = $null

try {
    $ApiKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($KeyPointer)
    $Headers = @{ "X-Api-Key" = $ApiKey }
    $Rows = @()

    foreach ($Ticker in $TickerList) {
        Write-Host ("Consultando " + $Ticker + "...")
        try {
            $EncodedTicker = [Uri]::EscapeDataString($Ticker)
            $FundamentalUrl = $BaseUrl + "/v1/tickers/" + $EncodedTicker + "/fundamentals?mode=recent"
            $HistoryUrl = $BaseUrl + "/v1/tickers/" + $EncodedTicker + "/multiplos-historico?freq=quarterly"

            $Fundamentals = Invoke-RestMethod -Method Get -Uri $FundamentalUrl -Headers $Headers -TimeoutSec 30
            # A resposta histórica já é uma coleção; @() aqui criaria um array aninhado no Windows PowerShell.
            $History = Invoke-RestMethod -Method Get -Uri $HistoryUrl -Headers $Headers -TimeoutSec 30

            $ValidHistory = @(
                $History |
                    Where-Object {
                        $null -ne $_.pl_ratio -and
                        [double]$_.pl_ratio -gt 0 -and
                        -not [double]::IsNaN([double]$_.pl_ratio) -and
                        -not [double]::IsInfinity([double]$_.pl_ratio)
                    }
            )

            $Minimum = $null
            $Maximum = $null
            if ($ValidHistory.Count -gt 0) {
                $Minimum = $ValidHistory | Sort-Object { [double]$_.pl_ratio } | Select-Object -First 1
                $Maximum = $ValidHistory | Sort-Object { [double]$_.pl_ratio } -Descending | Select-Object -First 1
            }

            $CurrentPL = $null
            if ($null -ne $Fundamentals.pl_ratio -and [double]$Fundamentals.pl_ratio -gt 0) {
                $CurrentPL = [double]$Fundamentals.pl_ratio
            }

            # ROE é percentual e pode ser positivo, zero ou negativo.
            $CurrentROE = $null
            if ($null -ne $Fundamentals.roe) {
                $CandidateROE = [double]$Fundamentals.roe
                if (-not [double]::IsNaN($CandidateROE) -and -not [double]::IsInfinity($CandidateROE)) {
                    $CurrentROE = $CandidateROE
                }
            }

            $Rows += [pscustomobject]@{
                ticker = $Ticker
                pl_current = $CurrentPL
                roe_current = $CurrentROE
                current_period = [string]$Fundamentals.period
                current_reference_date = [string]$Fundamentals.dt_refer
                pl_min = if ($null -ne $Minimum) { [double]$Minimum.pl_ratio } else { $null }
                min_period = if ($null -ne $Minimum) { [string]$Minimum.periodo } else { $null }
                pl_max = if ($null -ne $Maximum) { [double]$Maximum.pl_ratio } else { $null }
                max_period = if ($null -ne $Maximum) { [string]$Maximum.periodo } else { $null }
                error = $null
            }
        }
        catch {
            Write-Warning ("Falha ao consultar " + $Ticker + ": " + $_.Exception.Message)
            $Rows += [pscustomobject]@{
                ticker = $Ticker
                pl_current = $null
                roe_current = $null
                current_period = $null
                current_reference_date = $null
                pl_min = $null
                min_period = $null
                pl_max = $null
                max_period = $null
                error = "Consulta indisponível; verificar chave, cobertura ou limite da API."
            }
        }
    }

    $Payload = [ordered]@{
        schema_version = 1
        source = "Lummios"
        generated_at = [DateTime]::UtcNow.ToString("o")
        history_frequency = "quarterly (ITR/TTM)"
        historical_rule = "Mínimo e máximo entre observações trimestrais positivas disponíveis."
        tickers = $Rows
    }

    $Destination = [System.IO.Path]::GetFullPath($OutputPath)
    $Directory = [System.IO.Path]::GetDirectoryName($Destination)
    if (-not [System.IO.Directory]::Exists($Directory)) {
        [System.IO.Directory]::CreateDirectory($Directory) | Out-Null
    }
    $Json = ConvertTo-Json -InputObject $Payload -Depth 8
    [System.IO.File]::WriteAllText(
        $Destination,
        $Json,
        [System.Text.UTF8Encoding]::new($false)
    )
    Write-Host ""
    Write-Host ("Arquivo gerado: " + $Destination)
    Write-Host "A chave API não foi escrita no arquivo."
}
finally {
    if ($null -ne $KeyPointer -and $KeyPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($KeyPointer)
    }
    if ($null -ne $SecureKey) {
        $SecureKey.Dispose()
    }
    $ApiKey = $null
    $Headers = $null
}
