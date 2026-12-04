param([Parameter(Mandatory=$true)][string]$FrameFolder)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.FaceAnalysis.FaceDetector, Windows.Media.FaceAnalysis, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.FaceAnalysis.DetectedFace, Windows.Media.FaceAnalysis, ContentType=WindowsRuntime] | Out-Null
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
} | Select-Object -First 1
if (-not $asTask) { throw "Windows Runtime async adapter unavailable." }
function Await-WinRT($Operation, [Type]$ResultType) {
    $task = $asTask.MakeGenericMethod(@($ResultType)).Invoke($null, @($Operation))
    if (-not $task.Wait(30000)) { throw "Windows face analysis timed out." }
    return ,$task.Result
}
if (-not [Windows.Media.FaceAnalysis.FaceDetector]::IsSupported) { throw "Windows face detection is unavailable on this device." }
if (-not [Windows.Media.FaceAnalysis.FaceDetector]::IsBitmapPixelFormatSupported([Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8)) { throw "Windows face detection does not support Gray8." }
$folder = (Get-Item -LiteralPath $FrameFolder).FullName
$files = @(Get-ChildItem -LiteralPath $folder -File | Where-Object { $_.Name -match '^frame-\d{6}\.png$' } | Sort-Object Name)
if ($files.Count -lt 1 -or $files.Count -gt 240) { throw "Invalid bounded face sample count." }
$detector = Await-WinRT ([Windows.Media.FaceAnalysis.FaceDetector]::CreateAsync()) ([Windows.Media.FaceAnalysis.FaceDetector])
$frames = [System.Collections.Generic.List[object]]::new()
for ($i=0; $i -lt $files.Count; $i++) {
    if ($files[$i].Name -ne ('frame-{0:D6}.png' -f $i)) { throw "Face sample sequence is discontinuous." }
    $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($files[$i].FullName)) ([Windows.Storage.StorageFile])
    $stream = $null
    $bitmap = $null
    $gray = $null
    try {
        $stream = Await-WinRT ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
        $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        if ($bitmap.PixelWidth -lt 64 -or $bitmap.PixelHeight -lt 64 -or $bitmap.PixelWidth -gt 960 -or $bitmap.PixelHeight -gt 960) { throw "Invalid sampled frame geometry." }
        $gray = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($bitmap, [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8)
        $faces = Await-WinRT ($detector.DetectFacesAsync($gray)) ([System.Collections.Generic.IList[Windows.Media.FaceAnalysis.DetectedFace]])
        $boxes = @($faces | ForEach-Object {
            $b = $_.FaceBox
            @{ x = [double]$b.X; y = [double]$b.Y; width = [double]$b.Width; height = [double]$b.Height }
        })
        $frames.Add(@{index=$i; width=[int]$bitmap.PixelWidth; height=[int]$bitmap.PixelHeight; faces=$boxes})
    } finally {
        if ($gray) { $gray.Dispose() }
        if ($bitmap) { $bitmap.Dispose() }
        if ($stream) { $stream.Dispose() }
    }
}
[Console]::WriteLine((ConvertTo-Json -InputObject @{schema="studio.windows-face-samples.v1";frames=$frames.ToArray()} -Depth 6 -Compress))
