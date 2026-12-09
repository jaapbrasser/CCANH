#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Generates the bundled demo video clips (SPEC §12.3) in assets/demo/.
.DESCRIPTION
    Eight low-poly harbour scenes (issue #41), drawn for this project as SVG in
    scripts/demo-scenes/scenes.mjs, so there are no licensing questions. Each
    scene is an 8 s seamless loop. render.mjs draws the frames with headless
    Chromium (Playwright from frontend/node_modules: run `npm ci` in frontend/
    first) and pipes them to ffmpeg, which encodes a "main" (1280x720 @ 25 fps)
    and a "grid" (640x360 @ 15 fps) clip per scene, matching the demo cameras'
    stream profiles. Encoding settings live in render.mjs.

    Format: raw H.264 Annex-B elementary streams with access unit delimiters
    (one AUD per frame), Main profile, no B-frames, 2 s GOP. The server embeds
    them and replays them in real time (backend/src/streaming/demo.rs); the
    frame rate and size come from clips.json.

    Node, Playwright and ffmpeg are development tools only; none is needed at
    runtime. Rerun this script only when the scenes change, then commit
    assets/demo/.
.PARAMETER Scenes
    Only these scenes (default: all).
#>
[CmdletBinding()]
param([string[]]$Scenes = @())

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'assets/demo'
New-Item -ItemType Directory -Force $out | Out-Null
$profiles = @(
    @{ name = 'main'; width = 1280; height = 720; fps = 25 },
    @{ name = 'grid'; width = 640;  height = 360; fps = 15 }
)

# Renders and encodes in one go; frames are piped to ffmpeg, never stored.
node (Join-Path $PSScriptRoot 'demo-scenes/render.mjs') $out @Scenes

# The manifest lists every scene clip in assets/demo, in scene order.
$order = 'sts-crane', 'yard-rtg', 'straddle', 'gate', 'harbour-sea', 'quay-night', 'rail', 'perimeter'
$manifest = foreach ($scene in $order) {
    foreach ($prof in $profiles) {
        $file = "$scene-$($prof.name).h264"
        if (Test-Path (Join-Path $out $file)) {
            [ordered]@{
                scene = $scene; profile = $prof.name; file = $file
                width = $prof.width; height = $prof.height; fps = $prof.fps
            }
        }
    }
}
$manifest | ConvertTo-Json | Set-Content -Path (Join-Path $out 'clips.json') -Encoding utf8
$total = (Get-ChildItem $out -Filter *.h264 | Measure-Object Length -Sum).Sum
Write-Host "Wrote $(@($manifest).Count) clips, $([math]::Round($total / 1MB, 2)) MB total"
