$exe = "C:\Program Files\MariaDB 12.2\bin\mariadbd.exe"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$ini = Join-Path $root ".localdb\my.ini"
if (-not (Test-Path $exe)) {
  Write-Error "MariaDB was not found at $exe"
  exit 1
}
if (-not (Test-Path $ini)) {
  Write-Error "Missing $ini"
  exit 1
}
& $exe --defaults-file=$ini --port=3307 --bind-address=127.0.0.1 --console
