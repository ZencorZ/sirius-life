$ErrorActionPreference='Stop'
$version='v24.24.0'
$base="node-$version-win-x64"
$dir="$PSScriptRoot\.tools"
New-Item -ItemType Directory -Force $dir | Out-Null
if (!(Test-Path "$dir\$base\npm.cmd")){
$url="https://nodejs.org/dist/$version"
$hash=((Invoke-RestMethod "$url/SHASUMS256.txt") -split "`n" | Where-Object {$_.EndsWith("$base.zip")}) -split ' '
Invoke-WebRequest "$url/$base.zip" -OutFile "$dir\$base.zip"
if(!$hash -or (Get-FileHash "$dir\$base.zip").Hash -ne $hash[0]){throw 'Checksum mismatch'}
Expand-Archive "$dir\$base.zip" $dir -Force
}
$env:Path="$dir\$base;$env:Path"
$env:npm_config_cache="$dir\cache"
