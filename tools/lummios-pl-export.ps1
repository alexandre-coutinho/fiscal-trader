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

function Get-NormalizedFieldName {
    param([string]$Name)
    return ($Name.ToLowerInvariant() -replace "[^a-z0-9]", "")
}

function Get-FirstObjectField {
    param(
        [object]$Object,
        [string[]]$Names
    )
    if ($null -eq $Object) { return $null }
    foreach ($name in $Names) {
        $wanted = Get-NormalizedFieldName $name
        foreach ($property in $Object.PSObject.Properties) {
            if ($wanted -eq (Get-NormalizedFieldName $property.Name)) {
                return $property.Value
            }
        }
    }
    return $null
}

function Get-AnnualProfitRecordsRecursive {
    param(
        [object]$Node,
        [System.Collections.Generic.List[object]]$Records,
        [int]$Depth = 0
    )
    if ($null -eq $Node -or $Depth -gt 12) { return }

    if ($Node -is [System.Collections.IEnumerable] -and -not ($Node -is [string]) -and -not ($Node -is [System.Collections.IDictionary])) {
        foreach ($item in $Node) {
            Get-AnnualProfitRecordsRecursive -Node $item -Records $Records -Depth ($Depth + 1)
        }
        return
    }

    $periodValue = Get-FirstObjectField -Object $Node -Names @(
        "ano", "year", "exercicio", "ano_referencia", "periodo", "period",
        "periodo_referencia", "data_referencia", "dt_refer", "date"
    )

    $profitValue = $null
    foreach ($property in $Node.PSObject.Properties) {
        $field = Get-NormalizedFieldName $property.Name
        if (
            $field -in @(
                "lucroliquidocontroladores",
                "lucroliquidodoscontroladores",
                "lucrocontroladores",
                "lucrodoscontroladores",
                "lucroliquido",
                "lucrolq",
                "netincomecontrolling",
                "netincome"
            ) -or
            ($field -match "^lucro" -and ($field -match "liq" -or $field -match "control")) -or
            $field -match "^netincome"
        ) {
            $profitValue = $property.Value
            break
        }
    }

    $isTrailingTwelveMonths = $false
    $periodFieldNames = @("periodo", "period", "periodo_referencia", "period_type", "tipo_periodo", "label", "janela")
    foreach ($property in $Node.PSObject.Properties) {
        if ($periodFieldNames -contains (Get-NormalizedFieldName $property.Name)) {
            if ([string]$property.Value -match "(?i)(TTM|LTM|12M|12\s+meses)") {
                $isTrailingTwelveMonths = $true
                break
            }
        }
    }

    if ($null -ne $periodValue -and $null -ne $profitValue -and -not $isTrailingTwelveMonths) {
        $periodText = [string]$periodValue
        if ($periodText -notmatch "(?i)(TTM|LTM|12M|12\s+meses)") {
            $year = 0
            if ($periodValue -is [ValueType]) {
                try { $year = [int]$periodValue } catch { $year = 0 }
            }
            if ($year -lt 1900 -or $year -gt 2200) {
                if ($periodText -match "(?<year>19\d{2}|20\d{2}|21\d{2})") {
                    $year = [int]$Matches.year
                }
            }

            $profit = 0.0
            $validProfit = $false
            if ($profitValue -is [string]) {
                $validProfit = [double]::TryParse(
                    $profitValue,
                    [Globalization.NumberStyles]::Float,
                    [Globalization.CultureInfo]::InvariantCulture,
                    [ref]$profit
                )
            }
            else {
                try {
                    $profit = [double]$profitValue
                    $validProfit = $true
                }
                catch { $validProfit = $false }
            }

            if ($year -ge 1900 -and $year -le 2200 -and $validProfit -and
                -not [double]::IsNaN($profit) -and -not [double]::IsInfinity($profit)) {
                $Records.Add([pscustomobject]@{
                    year = $year
                    net_income = $profit
                    period = $periodText
                })
                return
            }
        }
    }

    if ($Node -is [System.Collections.IDictionary]) {
        foreach ($value in $Node.Values) {
            if ($null -ne $value -and -not ($value -is [string]) -and -not ($value -is [ValueType])) {
                Get-AnnualProfitRecordsRecursive -Node $value -Records $Records -Depth ($Depth + 1)
            }
        }
    }
    elseif ($Node -isnot [string] -and $Node -isnot [ValueType]) {
        foreach ($property in $Node.PSObject.Properties) {
            $value = $property.Value
            if ($null -ne $value -and -not ($value -is [string]) -and -not ($value -is [ValueType])) {
                Get-AnnualProfitRecordsRecursive -Node $value -Records $Records -Depth ($Depth + 1)
            }
        }
    }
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

            # A rota de resultados informa lucro líquido dos controladores por exercício.
            # A chamada é isolada: sua indisponibilidade não descarta P/L nem ROE.
            $ProfitHistory = @()
            $ProfitHistoryError = $null
            try {
                $ResultsUrl = $BaseUrl + "/v1/public/tickers/" + $EncodedTicker + "/resultados"
                $ResultsResponse = Invoke-RestMethod -Method Get -Uri $ResultsUrl -Headers $Headers -TimeoutSec 30
                $ProfitRecordBuffer = New-Object "System.Collections.Generic.List[object]"
                Get-AnnualProfitRecordsRecursive -Node $ResultsResponse -Records $ProfitRecordBuffer
                $ProfitHistory = @(
                    $ProfitRecordBuffer |
                        Sort-Object year -Unique |
                        Select-Object -Last 10
                )
                if ($ProfitHistory.Count -eq 0) {
                    $ProfitHistoryError = "A resposta não apresentou exercícios anuais reconhecíveis."
                    Write-Warning ("Histórico de lucro não reconhecido para " + $Ticker + ". A coluna ficará indefinida.")
                }
            }
            catch {
                $ProfitHistoryError = "Consulta de resultados indisponível."
                Write-Warning ("Falha ao consultar o histórico de lucro de " + $Ticker + ": " + $_.Exception.Message)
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
                profit_history = @($ProfitHistory)
                profit_history_error = $ProfitHistoryError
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
                profit_history = @()
                profit_history_error = "Consulta de resultados indisponível."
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
        profit_history_source = "Lummios Public Ticker Resultados — lucro líquido dos controladores por exercício."
        profit_trend_rule = "Três exercícios anuais consecutivos; ascendente ou descendente somente quando as duas variações anuais superam 3% na mesma direção; estável quando ambas ficam dentro de ±3%; demais casos indefinidos."
        tickers = $Rows
    }

    $Destination = [System.IO.Path]::GetFullPath($OutputPath)
    $Directory = [System.IO.Path]::GetDirectoryName($Destination)
    if (-not [System.IO.Directory]::Exists($Directory)) {
        [System.IO.Directory]::CreateDirectory($Directory) | Out-Null
    }
    $Json = ConvertTo-Json -InputObject $Payload -Depth 12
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
