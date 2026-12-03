import { useCallback, useEffect, useRef, useState } from 'react';
import { Game } from './engine/game.js';
import { DIFFICULTY } from './engine/ai.js';
import { gradeRun, recordBest } from './engine/score.js';
import TabletMap from './TabletMap.jsx';
import './noctambule.css';

const QUALITIES = [
  { label: 'Low', value: 220 },
  { label: 'Med', value: 300 },
  { label: 'High', value: 400 },
];

const GRAPHICS = [
  {
    key: 'ultra',
    label: 'Ultra',
    blurb: 'GPU path — normal-mapped surfaces, real reflections, volumetric torch, bloom.',
  },
  {
    key: 'retro',
    label: 'Retro',
    blurb: 'The original software raycaster. Chunky pixels, runs on anything.',
  },
];

const CONTROLS = [
  ['W A S D', 'Move (ZQSD works too)'],
  ['Mouse', 'Look — click to capture'],
  ['Shift', 'Sprint (loud, tiring)'],
  ['Ctrl / C', 'Crouch (quiet, slow)'],
  ['F', 'Torch — it sees the light'],
  ['E', 'Take · hide in a locker · hold to hack or revive'],
  ['G', 'Throw a bolt as a decoy'],
  ['1 2 3', 'Wren: follow / hold / distract'],
  ['Tab', 'Tactical tablet'],
  ['Esc', 'Pause'],
];

const WREN_LABEL = {
  follow: 'On you',
  hold: 'Holding',
  scout: 'Scouting',
  hide: 'Frozen',
  distract: 'Drawing it off',
  downed: 'Down',
  gone: 'Gone',
};

function fmtTime(t) {
  const s = Math.floor(t || 0);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function Meter({ kind, value }) {
  return (
    <div className={`nct-meter ${kind}`}>
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export default function NoctambuleGame({ onExit }) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const gameRef = useRef(null);

  const [phase, setPhase] = useState('brief');
  const [difficulty, setDifficulty] = useState('pro');
  const [quality, setQuality] = useState(300);
  const [graphics, setGraphics] = useState('ultra');
  const [activeGraphics, setActiveGraphics] = useState(null);
  const [sound, setSound] = useState(true);
  const [voice, setVoice] = useState(true);
  const [hud, setHud] = useState(null);
  const [result, setResult] = useState(null);
  const [paused, setPaused] = useState(false);
  const [level, setLevel] = useState(null);
  const [coarse] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches,
  );

  /* ---- boot the engine whenever we enter the play phase ---- */
  useEffect(() => {
    if (phase !== 'play') return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const game = new Game(canvas, {
      difficulty,
      quality,
      graphics,
      onHud: setHud,
      // The engine can step detail down on its own if the GPU cannot keep up;
      // mirror that back so the settings never lie about what is running.
      onQuality: setQuality,
      onEnd: (r) => {
        const g = gradeRun(r);
        const best = g.grade === '—' ? null : recordBest(r.difficulty, g.score);
        setResult({ ...r, grade: g, best });
        setPhase('over');
        if (document.pointerLockElement) document.exitPointerLock();
      },
    });
    gameRef.current = game;
    setLevel(game.lv);
    // May differ from the request: WebGL2 can be missing, and we fall back.
    setActiveGraphics(game.graphics);
    game.audio.setEnabled(sound);
    game.voice.setEnabled(voice);

    const fit = () => {
      const el = wrapRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      game.resize(Math.max(320, r.width), Math.max(240, r.height), quality);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrapRef.current);
    game.start();

    return () => {
      ro.disconnect();
      game.destroy();
      gameRef.current = null;
    };
    // `quality` and `sound` are applied imperatively below so changing them
    // mid-heist never restarts the run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, difficulty, graphics]);

  useEffect(() => {
    const g = gameRef.current;
    if (!g) return;
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    g.resize(Math.max(320, r.width), Math.max(240, r.height), quality);
  }, [quality]);

  useEffect(() => {
    gameRef.current?.audio.setEnabled(sound);
  }, [sound]);

  useEffect(() => {
    gameRef.current?.voice.setEnabled(voice);
  }, [voice]);

  useEffect(() => {
    gameRef.current?.setPaused(paused);
  }, [paused]);

  /* ---- pause plumbing ---- */
  useEffect(() => {
    if (phase !== 'play') return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setPaused((p) => !p);
    };
    const onLock = () => {
      if (!document.pointerLockElement && !coarse) setPaused(true);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerlockchange', onLock);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerlockchange', onLock);
    };
  }, [phase, coarse]);

  const beginRun = useCallback(() => {
    setResult(null);
    setHud(null);
    setPaused(false);
    setPhase('play');
  }, []);

  const retry = useCallback(() => {
    setPhase('brief');
    // a tick later the brief screen's Start puts us back in
    setResult(null);
  }, []);

  const grabPointer = useCallback(() => {
    if (paused) return;
    gameRef.current?.requestPointerLock();
  }, [paused]);

  const holdBtn = (name) => ({
    onPointerDown: (e) => {
      e.preventDefault();
      if (gameRef.current) gameRef.current.buttons[name] = true;
    },
    onPointerUp: () => {
      if (gameRef.current) gameRef.current.buttons[name] = false;
    },
    onPointerLeave: () => {
      if (gameRef.current) gameRef.current.buttons[name] = false;
    },
  });

  /* ------------------------------------------------------------ */

  if (phase === 'brief') {
    return (
      <div className="nct">
        <div className="nct-screen">
          <h1 className="nct-title">NOCTAMBULE</h1>
          <div className="nct-tagline">Stealth · Heist · Horror</div>
          <p className="nct-body">
            Meridian Trust, 03:40. The bank&apos;s insurers keep something on
            retainer for nights like this — the night crews call it{' '}
            <strong>the Warden</strong>. Take <strong>six pieces</strong> out of
            the building, at least <strong>two of them data</strong>, and reach
            the fire stairwell. Cameras cost you information. Drones cost you your
            position. <strong>It</strong> costs you the run.
          </p>
          <p className="nct-body" style={{ color: '#e0a13a' }}>
            It moves faster than you sprint. You will not outrun it. Break line
            of sight, kill your torch, crouch, and let it lose the thread.
          </p>
          <p className="nct-body">
            <strong>Wren</strong> is on the job with you. She calls what she
            sees, pockets anything she walks over, and freezes when it gets
            close. Send her to make noise somewhere else and it will go and
            look — that is the only way to move it off you on purpose. If it
            catches her she goes down, and if you leave her there, it comes
            back for her.
          </p>

          <div className="nct-diffs">
            {Object.entries(DIFFICULTY).map(([key, d]) => (
              <button
                key={key}
                type="button"
                className="nct-diff"
                aria-pressed={difficulty === key}
                onClick={() => setDifficulty(key)}
              >
                <b>{d.label}</b>
                <span>{d.blurb}</span>
              </button>
            ))}
          </div>

          <div className="nct-keys">
            {CONTROLS.map(([k, v]) => (
              <div key={k}>
                <b>{k}</b> {v}
              </div>
            ))}
          </div>

          <div className="nct-diffs">
            {GRAPHICS.map((g) => (
              <button
                key={g.key}
                type="button"
                className="nct-diff"
                aria-pressed={graphics === g.key}
                onClick={() => setGraphics(g.key)}
              >
                <b>{g.label}</b>
                <span>{g.blurb}</span>
              </button>
            ))}
          </div>

          <div className="nct-quality">
            Detail
            {QUALITIES.map((q) => (
              <button
                key={q.value}
                type="button"
                aria-pressed={quality === q.value}
                onClick={() => setQuality(q.value)}
              >
                {q.label}
              </button>
            ))}
          </div>

          <div className="nct-actions">
            <button type="button" className="nct-btn" onClick={beginRun}>
              Go in
            </button>
            {onExit && (
              <button type="button" className="nct-btn ghost" onClick={onExit}>
                Back
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const pr = hud?.predator;
  const hunting = pr?.hunting;
  const dangerOpacity = Math.min(0.9, Math.max(0, hud?.dread || 0) ** 1.6);

  return (
    <div className="nct" ref={wrapRef}>
      {/* Keyed on the mode: a canvas can only ever vend one context type, so
          switching pipelines has to mint a fresh element. */}
      <canvas key={graphics} ref={canvasRef} className="nct-canvas" onClick={grabPointer} />

      <div className="nct-hud">
        {hud?.inLocker && (
          <div className={`nct-locker ${hud.lockerWitnessed ? 'seen' : ''}`} aria-hidden="true">
            <div className="nct-locker-slats" />
          </div>
        )}
        <div className="nct-danger" style={{ opacity: dangerOpacity }} />
        {!paused && <div className="nct-reticle" />}
        {hunting && <div className="nct-hunting">It is coming</div>}

        {hud && (
          <>
            <div className="nct-panel nct-topleft">
              <span className="nct-label">The take</span>
              <div className="nct-big">
                <span className={hud.items >= hud.needItems ? 'nct-obj-done' : 'nct-obj-todo'}>
                  {hud.items}
                </span>
                <span className="nct-sub"> / {hud.needItems} pieces</span>
              </div>
              <div className="nct-sub">
                data{' '}
                <span className={hud.data >= hud.needData ? 'nct-obj-done' : 'nct-obj-todo'}>
                  {hud.data}/{hud.needData}
                </span>
                {'  ·  '}${(hud.value / 1000).toFixed(0)}k
              </div>
              {hud.prize && (
                <div className={`nct-prize ${hud.prizeTaken ? 'done' : ''}`}>
                  contract · {hud.prize}
                </div>
              )}
              <div className="nct-chips">
                <span className="nct-chip">{hud.zone || '—'}</span>
                {hud.hidden && <span className="nct-chip good">Hidden</span>}
                {hud.strikes <= 1 && <span className="nct-chip warn">Last strike</span>}
              </div>
            </div>

            <div className="nct-panel nct-topright">
              <span className="nct-label">Clock</span>
              <div className="nct-big">{fmtTime(hud.time)}</div>
              <span className="nct-label" style={{ marginTop: 6 }}>Heat</span>
              <Meter kind="heat" value={hud.heat * 100} />
              {hud.cameraDetect > 0.02 && (
                <>
                  <span className="nct-label">Camera lock</span>
                  <Meter kind="detect" value={hud.cameraDetect * 100} />
                </>
              )}
              <div className="nct-sub">bolts ×{hud.noisemakers}</div>
            </div>

            <div className="nct-panel nct-bottomleft">
              <span className="nct-label">Stamina</span>
              <Meter kind="stam" value={hud.stamina} />
              <span className="nct-label">Torch</span>
              <Meter kind="batt" value={hud.battery} />
              <div className="nct-chips">
                <span className={`nct-chip ${hud.flashlight ? 'warn' : ''}`}>Torch</span>
                <span className={`nct-chip ${hud.crouching ? 'on' : ''}`}>Crouch</span>
                <span className={`nct-chip ${hud.sprinting ? 'warn' : ''}`}>Sprint</span>
              </div>
            </div>

            <div className="nct-panel nct-bottomright">
              <span className="nct-label">Wren</span>
              <div className={`nct-wren ${hud.companion.state}`}>
                {WREN_LABEL[hud.companion.state] || hud.companion.state}
              </div>
              {hud.companion.state === 'downed' && (
                <div className="nct-meter revive">
                  <i style={{ width: `${hud.companion.reviveProgress * 100}%` }} />
                </div>
              )}
              {hud.companion.active && (
                <div className="nct-orders">
                  <span className={hud.companion.order === 'follow' ? 'on' : ''}>1 follow</span>
                  <span className={hud.companion.order === 'hold' ? 'on' : ''}>2 hold</span>
                  <span>3 distract</span>
                </div>
              )}
              {hud.companion.bagged > 0 && (
                <div className="nct-sub">she has bagged {hud.companion.bagged}</div>
              )}
            </div>

            {hud.subtitle && (
              <div className="nct-subtitle">
                <b>WREN</b> {hud.subtitle}
              </div>
            )}

            {hud.prompt && <div className="nct-prompt">{hud.prompt}</div>}
            {hud.progress > 0 && (
              <div className="nct-progress">
                <i style={{ width: `${hud.progress * 100}%` }} />
              </div>
            )}

            <div className="nct-messages">
              {hud.messages.map((m, i) => (
                <div key={`${i}-${m}`}>{m}</div>
              ))}
            </div>
          </>
        )}

        {coarse && !paused && phase === 'play' && (
          <div className="nct-touch">
            <button type="button" {...holdBtn('crouch')}>Crouch</button>
            <button type="button" {...holdBtn('sprint')}>Run</button>
            <button type="button" {...holdBtn('interact')}>Use</button>
            <button type="button" onClick={() => gameRef.current?.toggleFlashlight()}>Torch</button>
            <button type="button" onClick={() => gameRef.current?.throwNoisemaker()}>Bolt</button>
            <button
              type="button"
              onClick={() => {
                const g = gameRef.current;
                if (g) g.tablet = !g.tablet;
              }}
            >
              Map
            </button>
          </div>
        )}
      </div>

      {hud?.tablet && !paused && (
        <div className="nct-tablet">
          <div className="nct-tablet-frame">
            <div className="nct-tablet-head">
              <span>Meridian Trust — floorplan</span>
              <span>{fmtTime(hud.time)}</span>
            </div>
            <TabletMap level={level} hud={hud} />
            <div className="nct-legend">
              <span style={{ color: '#e0a13a' }}>cash</span>
              <span style={{ color: '#5cffa8' }}>data / exit</span>
              <span style={{ color: '#c8a6ff' }}>locker</span>
              <span style={{ color: '#ff4d4d' }}>contact sector</span>
              <span style={{ color: '#fff' }}>you</span>
            </div>
          </div>
        </div>
      )}

      {paused && phase === 'play' && (
        <div className="nct-screen">
          <h1 className="nct-title" style={{ fontSize: 'clamp(30px, 7vw, 56px)' }}>Paused</h1>
          <div className="nct-quality">
            Detail
            {QUALITIES.map((q) => (
              <button
                key={q.value}
                type="button"
                aria-pressed={quality === q.value}
                onClick={() => setQuality(q.value)}
              >
                {q.label}
              </button>
            ))}
          </div>
          <div className="nct-quality">
            Sound
            <button type="button" aria-pressed={sound} onClick={() => setSound(true)}>On</button>
            <button type="button" aria-pressed={!sound} onClick={() => setSound(false)}>Off</button>
          </div>
          <div className="nct-quality">
            Wren&apos;s voice
            <button type="button" aria-pressed={voice} onClick={() => setVoice(true)}>On</button>
            <button type="button" aria-pressed={!voice} onClick={() => setVoice(false)}>Subtitles only</button>
          </div>
          <div className="nct-quality" style={{ opacity: 0.75 }}>
            Renderer
            <span style={{ color: 'var(--nct-text)' }}>
              {activeGraphics === 'ultra' ? 'WebGL2 · Ultra' : 'Software · Retro'}
            </span>
          </div>
          <div className="nct-actions">
            <button
              type="button"
              className="nct-btn"
              onClick={() => {
                setPaused(false);
                if (!coarse) setTimeout(() => gameRef.current?.requestPointerLock(), 0);
              }}
            >
              Resume
            </button>
            <button type="button" className="nct-btn ghost" onClick={retry}>
              Abandon run
            </button>
          </div>
        </div>
      )}

      {phase === 'over' && result && (
        <div className="nct-screen">
          <div className={`nct-verdict ${result.result === 'extracted' ? 'win' : 'lose'}`}>
            {result.result === 'extracted' ? 'Clean' : 'Busted'}
          </div>
          <p className="nct-body">
            {result.result === 'extracted'
              ? 'You made the stairwell. Nobody is looking for a face nobody saw.'
              : 'It did not hit you very hard. It did not have to — the sirens were already close.'}
          </p>
          {result.grade && result.grade.grade !== '—' && (
            <div className="nct-grade">
              <div className={`nct-grade-letter g-${result.grade.grade}`}>{result.grade.grade}</div>
              <div className="nct-grade-parts">
                {result.grade.parts.map((p) => (
                  <div key={p.label}>
                    <span>{p.label}</span>
                    <b className={p.pts < 0 ? 'neg' : ''}>{p.pts > 0 ? '+' : ''}{p.pts}</b>
                  </div>
                ))}
                <div className="total">
                  <span>Score</span>
                  <b>{result.grade.score}</b>
                </div>
                {result.best && (
                  <div className="best">
                    {result.best.isNew ? 'New best on this contract' : `Best: ${result.best.best}`}
                  </div>
                )}
              </div>
            </div>
          )}
          <div className="nct-result-stats">
            <div>
              <b>{fmtTime(result.time)}</b>
              <span className="nct-label">inside</span>
            </div>
            <div>
              <b>{result.bag.items}</b>
              <span className="nct-label">pieces</span>
            </div>
            <div>
              <b>${(result.bag.value / 1000).toFixed(0)}k</b>
              <span className="nct-label">value</span>
            </div>
            <div>
              <b>{DIFFICULTY[result.difficulty]?.label}</b>
              <span className="nct-label">contract</span>
            </div>
          </div>
          <div className="nct-actions">
            <button type="button" className="nct-btn" onClick={beginRun}>
              Run it again
            </button>
            <button type="button" className="nct-btn ghost" onClick={retry}>
              Briefing
            </button>
            {onExit && (
              <button type="button" className="nct-btn ghost" onClick={onExit}>
                Leave
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
