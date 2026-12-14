Source of media/bg/1.mp4 (30 s abstract motion graphics, seamless loop, 1080p, no audio).
Render: `mkdir frames && node render.js 0 360 & node render.js 360 720` (needs playwright), then
`ffmpeg -framerate 24 -i frames/%04d.jpg -c:v libx264 -preset slow -crf 27 -pix_fmt yuv420p -movflags +faststart -an ../../media/bg/1.mp4`
