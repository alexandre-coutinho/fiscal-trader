$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$handler = Join-Path $PSScriptRoot "lummios-local-bridge.ps1"
if (-not (Test-Path -LiteralPath $handler -PathType Leaf)) {
    throw "Arquivo lummios-local-bridge.ps1 não encontrado."
}
$powerShellExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not (Test-Path -LiteralPath $powerShellExe -PathType Leaf)) {
    throw "Windows PowerShell 5.1 não encontrado."
}

$protocolKey = "HKCU:\Software\Classes\fiscaltrader"
$commandKey = Join-Path $protocolKey "shell\open\command"
New-Item -Path $commandKey -Force | Out-Null
Set-Item -LiteralPath $protocolKey -Value "URL:Fiscal Trader Lummios Bridge"
New-ItemProperty -LiteralPath $protocolKey -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
$command = '"{0}" -NoLogo -NoProfile -ExecutionPolicy Bypass -NoExit -File "{1}" "%1"' -f $powerShellExe, $handler
Set-Item -LiteralPath $commandKey -Value $command

Write-Host "Protocolo fiscaltrader:// registrado para este usuário do Windows." -ForegroundColor Green
Write-Host "O botão 2 da página Sinais poderá iniciar a ponte local no PowerShell."
Write-Host "Nenhuma chave da API foi solicitada ou armazenada nesta configuração."