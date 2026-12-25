# Bước riêng của marketing cho lệnh `xuankhuong` (xem %USERPROFILE%\bin\xuankhuong\xuankhuong.ps1).
#
# Dự án này chạy Node 26 (ghim ở .nvmrc), trong khi Node mặc định của máy là 24 và Nocovy / Phát Thu vẫn dùng bản đó.
# Node 26 cài song song (bản zip) ở %LOCALAPPDATA%\Programs\node-v<phiên bản>-win-x64 và chỉ được đặt lên đầu PATH
# cho lần chạy này: npm install và mọi app con thừa hưởng PATH đó, Node mặc định của máy không đổi.

$want = (Get-Content (Join-Path $ProjectRoot '.nvmrc') -TotalCount 1).Trim() -replace '^v', ''
$nodeDir = Join-Path $env:LOCALAPPDATA "Programs\node-v$want-win-x64"

if (-not (Test-Path (Join-Path $nodeDir 'node.exe'))) {
  Write-Warn2 "Chưa có Node $want ở $nodeDir."
  if (-not (Confirm-Yes "Tải Node $want (bản zip, kiểm SHA256) về đó?")) { Stop-WithError "Dự án cần Node $want." }
  $zip = "node-v$want-win-x64.zip"
  $tmp = Join-Path $env:TEMP $zip
  Invoke-WebRequest "https://nodejs.org/dist/v$want/$zip" -OutFile $tmp -UseBasicParsing
  $sums = (Invoke-WebRequest "https://nodejs.org/dist/v$want/SHASUMS256.txt" -UseBasicParsing).Content
  $expected = ($sums -split "`n" | Where-Object { $_ -match [regex]::Escape($zip) } | Select-Object -First 1).Split(' ')[0]
  $actual = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
  if (-not $expected -or $actual -ne $expected) { Remove-Item $tmp; Stop-WithError "SHA256 của $zip không khớp — đã huỷ." }
  Expand-Archive $tmp -DestinationPath (Join-Path $env:LOCALAPPDATA 'Programs') -Force
  Remove-Item $tmp
}

$env:Path = "$nodeDir;" + $env:Path
Write-Ok ("Dùng Node " + (node --version) + " của dự án (" + $nodeDir + ")")