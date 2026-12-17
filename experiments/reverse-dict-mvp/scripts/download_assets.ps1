param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$AssetsDir = Join-Path $RootDir "assets"
$ModelDir = Join-Path $AssetsDir "model"
$CorpusDir = Join-Path $AssetsDir "corpus"

New-Item -ItemType Directory -Force -Path $ModelDir | Out-Null
New-Item -ItemType Directory -Force -Path $CorpusDir | Out-Null

function Download-WithFallback {
    param(
        [string]$DestPath,
        [string[]]$Urls,
        [int64]$MinBytes = 100
    )

    if (-not $Force -and (Test-Path $DestPath)) {
        $existing = Get-Item $DestPath
        if ($existing.Length -ge $MinBytes) {
            Write-Host "[SKIP] $(Split-Path -Leaf $DestPath) already exists ($($existing.Length) bytes)"
            return
        }
    }

    $tmpPath = "$DestPath.tmp"
    foreach ($url in $Urls) {
        Write-Host "[GET ] $url -> $DestPath"
        try {
            if (Test-Path $tmpPath) { Remove-Item -Force $tmpPath }
            & curl.exe -fL --retry 2 --connect-timeout 15 --max-time 300 -o $tmpPath $url
            if ($LASTEXITCODE -eq 0 -and (Test-Path $tmpPath)) {
                $len = (Get-Item $tmpPath).Length
                if ($len -ge $MinBytes) {
                    Move-Item -Force $tmpPath $DestPath
                    Write-Host "[OK  ] Saved $(Split-Path -Leaf $DestPath) ($len bytes)"
                    return
                }
                Write-Warning "Downloaded file too small ($len bytes < $MinBytes), trying next mirror..."
            }
        }
        catch {
            Write-Warning "Failed from $url : $_"
        }
    }

    if (Test-Path $tmpPath) { Remove-Item -Force $tmpPath }
    throw "All download sources failed for $DestPath"
}

$hfBase = if ($env:HF_ENDPOINT) {
    $env:HF_ENDPOINT.TrimEnd('/')
} else {
    $null
}

$modelFiles = @(
    @{ Name = "config.json"; MinBytes = 200 },
    @{ Name = "tokenizer.json"; MinBytes = 50000 },
    @{ Name = "model.safetensors"; MinBytes = 50000000 }
)

foreach ($mf in $modelFiles) {
    $name = $mf.Name
    $urls = @()
    if ($hfBase) {
        $urls += "$hfBase/BAAI/bge-small-zh-v1.5/resolve/main/$name"
    }
    $urls += "https://hf-mirror.com/BAAI/bge-small-zh-v1.5/resolve/main/$name"
    $urls += "https://huggingface.co/BAAI/bge-small-zh-v1.5/resolve/main/$name"

    Download-WithFallback -DestPath (Join-Path $ModelDir $name) -Urls $urls -MinBytes $mf.MinBytes
}

$corpusFiles = @(
    @{
        File = "idiom.json"
        MinBytes = 1000000
        Urls = @(
            "https://raw.githubusercontent.com/pwxcoo/chinese-xinhua/master/data/idiom.json",
            "https://cdn.jsdelivr.net/gh/pwxcoo/chinese-xinhua@master/data/idiom.json",
            "https://ghfast.top/https://raw.githubusercontent.com/pwxcoo/chinese-xinhua/master/data/idiom.json"
        )
    },
    @{
        File = "ci.json"
        MinBytes = 5000000
        Urls = @(
            "https://raw.githubusercontent.com/pwxcoo/chinese-xinhua/master/data/ci.json",
            "https://cdn.jsdelivr.net/gh/pwxcoo/chinese-xinhua@master/data/ci.json",
            "https://ghfast.top/https://raw.githubusercontent.com/pwxcoo/chinese-xinhua/master/data/ci.json"
        )
    },
    @{
        File = "jieba_dict.txt"
        MinBytes = 1000000
        Urls = @(
            "https://raw.githubusercontent.com/fxsjy/jieba/master/jieba/dict.txt",
            "https://cdn.jsdelivr.net/gh/fxsjy/jieba@master/jieba/dict.txt",
            "https://ghfast.top/https://raw.githubusercontent.com/fxsjy/jieba/master/jieba/dict.txt"
        )
    }
)

foreach ($cf in $corpusFiles) {
    Download-WithFallback -DestPath (Join-Path $CorpusDir $cf.File) -Urls $cf.Urls -MinBytes $cf.MinBytes
}

Write-Host "`nValidating downloaded assets..."
$null = Get-Content -Raw -Encoding UTF8 (Join-Path $ModelDir "config.json") | ConvertFrom-Json
$null = Get-Content -Raw -Encoding UTF8 (Join-Path $CorpusDir "idiom.json") | ConvertFrom-Json
$null = Get-Content -Raw -Encoding UTF8 (Join-Path $CorpusDir "ci.json") | ConvertFrom-Json

$lineCount = (Get-Content (Join-Path $CorpusDir "jieba_dict.txt") | Measure-Object -Line).Lines
if ($lineCount -lt 100000) {
    throw "jieba_dict.txt line count unexpectedly low: $lineCount"
}

Write-Host "[DONE] All MIT assets verified successfully (jieba lines: $lineCount)."
