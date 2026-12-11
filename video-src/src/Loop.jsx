import { staticFile, AbsoluteFill, Sequence, useCurrentFrame, interpolate, spring, useVideoConfig, delayRender, continueRender } from 'remotion';
import { useEffect, useState } from 'react';

const LIME = '#dcff1e', BG = '#0b0b0c', TEXT = '#ececec', MUTED = '#8d8d93', CYAN = '#4fd8ff';
const DISPLAY = "'Archivo', 'Arial Black', sans-serif", MONO = "'JetBrains Mono', monospace";
const disp = { fontFamily: DISPLAY, fontWeight: 900, fontStretch: '125%', textTransform: 'uppercase', lineHeight: 0.9, letterSpacing: '-0.01em' };
const mono = { fontFamily: MONO, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.3em' };

function useFonts() {
  const [h] = useState(() => delayRender('fonts'));
  useEffect(() => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = staticFile('fonts.css');
    document.head.appendChild(l);
    l.onload = () => Promise.all([document.fonts.load(`900 100px Archivo`), document.fonts.load(`700 40px "JetBrains Mono"`)]).then(() => continueRender(h));
    l.onerror = () => continueRender(h);
  }, [h]);
}

const Stripes = () => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{ background: `repeating-linear-gradient(115deg, rgba(220,255,30,.05) 0 3px, transparent 3px 90px)`, backgroundPosition: `${f * 2}px 0` }} />;
};
const Glow = ({ x = '20%', y = '110%', c = 'rgba(220,255,30,.16)' }) => (
  <AbsoluteFill style={{ background: `radial-gradient(70% 55% at ${x} ${y}, ${c}, transparent 70%)` }} />
);
const fadeInOut = (f, dur, a = 10) => interpolate(f, [0, a, dur - a, dur], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

// 1. Logo slam
const Intro = () => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig();
  const s = spring({ frame: f - 6, fps, config: { damping: 11, mass: 0.8 } });
  const x = spring({ frame: f - 18, fps, config: { damping: 8 } });
  const sub = interpolate(f, [30, 45], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const flash = interpolate(f, [6, 10, 22], [0, 0.6, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', opacity: fadeInOut(f, 240, 8) }}>
      <AbsoluteFill style={{ background: LIME, opacity: flash }} />
      <div style={{ ...mono, color: LIME, fontSize: 40, opacity: sub, marginBottom: 30 }}>GIM's own fitness race</div>
      <div style={{ ...disp, fontStyle: 'italic', fontSize: 360, color: '#d9d9d9', transform: `scale(${interpolate(s, [0, 1], [3, 1])})`, opacity: s }}>
        GYRO<span style={{ color: LIME, fontStyle: 'normal', display: 'inline-block', transform: `rotate(${interpolate(x, [0, 1], [-90, 0])}deg) scale(${x})`, textShadow: `0 0 60px rgba(220,255,30,${0.4 + 0.3 * Math.sin(f / 8)})` }}>X</span>
      </div>
      <div style={{ ...mono, color: TEXT, fontSize: 46, marginTop: 40, opacity: sub, transform: `translateY(${(1 - sub) * 40}px)` }}>14–15 Dec 2026 · MPH · 6 PM</div>
    </AbsoluteFill>
  );
};

// 2. The course, one station at a time
const STN = [
  ['01', 'Burpee Broad Jumps', '80 m'], ['02', 'Weighted Lunges', '20 kg · 80 m'],
  ['03', "Farmer's Carry", '200 m'], ['04', 'Spider-Man Crawl', '20 m'],
];
const Station = ({ n, name, d, last }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig();
  const a = spring({ frame: f, fps, config: { damping: 14 } });
  const run = spring({ frame: f - 40, fps, config: { damping: 12 } });
  const bar = interpolate(f, [40, 90], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ padding: '120px 140px', justifyContent: 'center', opacity: fadeInOut(f, 120, 6) }}>
      <div style={{ ...mono, color: MUTED, fontSize: 36 }}>Station {n} of 04</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 50, transform: `translateX(${(1 - a) * -300}px)`, opacity: a }}>
        <div style={{ ...disp, fontSize: 320, color: LIME }}>{n}</div>
        <div>
          <div style={{ ...disp, fontSize: 150, color: TEXT }}>{name}</div>
          <div style={{ ...mono, fontSize: 48, color: LIME, marginTop: 20 }}>{d}</div>
        </div>
      </div>
      <div style={{ marginTop: 60, display: 'flex', alignItems: 'center', gap: 40, opacity: run, transform: `translateY(${(1 - run) * 40}px)` }}>
        <div style={{ ...disp, fontSize: 80, color: last ? LIME : CYAN }}>{last ? 'Then 1 km · clock stops' : '+ 1 km run'}</div>
        <div style={{ flex: 1, height: 16, background: '#222' }}><div style={{ width: `${bar * 100}%`, height: '100%', background: last ? LIME : CYAN }} /></div>
      </div>
    </AbsoluteFill>
  );
};

// 3. Crowd call
const WORDS = ['Cheer', 'Them', 'Home'];
const Outro = () => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', opacity: fadeInOut(f, 240, 10) }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
        {WORDS.map((w, i) => {
          const s = spring({ frame: f - i * 10, fps, config: { damping: 9 } });
          return <div key={w} style={{ ...disp, fontSize: 190, color: i === 2 ? BG : TEXT, background: i === 2 ? LIME : 'transparent', padding: i === 2 ? '0 30px' : 0, transform: `translateY(${(1 - s) * 200}px) rotate(${(1 - s) * -8}deg)`, opacity: s }}>{w}</div>;
        })}
      </div>
      <div style={{ ...mono, color: LIME, fontSize: 44, marginTop: 40, opacity: interpolate(f, [40, 60], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }}>4 stations · 4 km · 1 clock</div>
      <div style={{ ...mono, color: MUTED, fontSize: 32, marginTop: 24, opacity: interpolate(f, [60, 80], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }}>Live results on this screen</div>
    </AbsoluteFill>
  );
};

export const Loop = () => {
  useFonts();
  return (
    <AbsoluteFill style={{ background: BG, overflow: 'hidden' }}>
      <Stripes /><Glow /><Glow x="95%" y="-10%" c="rgba(79,216,255,.10)" />
      <Sequence durationInFrames={240}><Intro /></Sequence>
      {STN.map(([n, name, d], i) => (
        <Sequence key={n} from={240 + i * 120} durationInFrames={120}><Station n={n} name={name} d={d} last={i === 3} /></Sequence>
      ))}
      <Sequence from={720} durationInFrames={240}><Outro /></Sequence>
    </AbsoluteFill>
  );
};
