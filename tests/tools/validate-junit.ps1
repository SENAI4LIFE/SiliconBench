param(
    [string]$Schema = (Join-Path $PSScriptRoot '../../tools/cli/siliconbench-junit.xsd'),
    [string[]]$Reports = @((Get-ChildItem (Join-Path $PSScriptRoot '../junit/*.xml')).FullName)
)
$ErrorActionPreference = 'Stop'
function Test-Report([string]$ReportText) {
    $settings = [System.Xml.XmlReaderSettings]::new()
    $settings.XmlResolver = $null
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.ValidationType = [System.Xml.ValidationType]::Schema
    $null = $settings.Schemas.Add($null, $Schema)
    $settings.add_ValidationEventHandler({ param($sender, $event) throw $event.Exception })
    $reader = [System.Xml.XmlReader]::Create([System.IO.StringReader]::new($ReportText), $settings)
    try { while ($reader.Read()) {} } finally { $reader.Dispose() }
}
foreach ($report in $Reports) {
    $text = Get-Content -LiteralPath $report -Raw
    Test-Report $text
    foreach ($attribute in @('tests', 'failures', 'errors', 'skipped', 'time', 'timestamp', 'hostname', 'classname', 'name')) {
        $invalid = [regex]::Replace($text, " $attribute=`"[^`"]*`"", '')
        $rejected = $false
        try { Test-Report $invalid } catch { $rejected = $true }
        if (-not $rejected) { throw "Schema accepted missing $attribute" }
    }
    foreach ($invalid in @(
        ([regex]::Replace($text, '(<testcase[^>]*?) time="[^"]*"', '$1')),
        ($text -replace 'time="[^"]*"', 'time="-1"'),
        ($text -replace 'hostname="localhost"', 'hostname="host"'),
        ($text -replace 'timestamp="[^"]*"', 'timestamp="invalid"')
    )) {
        $rejected = $false
        try { Test-Report $invalid } catch { $rejected = $true }
        if (-not $rejected) { throw 'Schema accepted invalid report metadata' }
    }
}
Write-Output "$($Reports.Count) JUnit fixtures validated; missing metadata rejected."
