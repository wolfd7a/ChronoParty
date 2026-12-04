import { useCallback, useEffect, useRef, useState } from 'react';
import { Game } from './engine/game.js';
import { DIFFICULTY } from './engine/ai.js';
import { gradeRun, recordBest } from './engine/score.js';
import TabletMap from './TabletMap.jsx';
import { T, detectLang, setLang, ui } from './i18n.js';
import './noctambule.css';

setLang(detectLang());

const QUALITIES = [
  { key: 'qLow', value: 220 },
  { key: 'qHigh', value: 300 },
  { key: 'qUltra', value: 400 },
];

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

function Seg({ label, options, value, onChange }) {
  return (
    <div className="nct-seg">
      <span className="nct-seg-label">{label}</span>
      <div className="nct-seg-opts">
        {options.map((o) => (
          <button key={String(o.value)} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Settings shared by the title screen and the pause menu. */
function Settings({ L, quality, setQuality, sound, setSound, voice, setVoice, lang, changeLang, graphics, setGraphics, inRun }) {
  return (
    <div className="nct-settings">
      <Seg
        label={L.language}
        value={lang}
        onChange={changeLang}
        options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]}
      />
      {!inRun && (
        <div className="nct-cards two">
          {[
            ['ultra', L.g3d, L.g3dBlurb],
            ['retro', L.gRetro, L.gRetroBlurb],
          ].map(([k, label, blurb]) => (
            <button key={k} type="button" className="nct-card" aria-pressed={graphics === k} onClick={() => setGraphics(k)}>
              <b>{label}</b>
              <span>{blurb}</span>
            </button>
          ))}
        </div>
      )}
      <Seg label={L.detail} value={quality} onChange={setQuality} options={QUALITIES.map((q) => ({ value: q.value, label: L[q.key] }))} />
      <Seg label={L.sound} value={sound} onChange={setSound} options={[{ value: true, label: L.on }, { value: false, label: L.off }]} />
      <Seg label={L.voice} value={voice} onChange={setVoice} options={[{ value: true, label: L.voiceOn }, { value: false, label: L.voiceOff }]} />
    </div>
  );
}

export default function NoctambuleGame({ onExit }) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const gameRef = useRef(null);

  const [phase, setPhase] = useState('menu');
  const [tab, setTab] = useState('briefing');
  const [lang, setLangState] = useState(detectLang());
  const [difficulty, setDifficulty] = useState('pro');
  const [quality, setQuality] = useState(300);
  const [graphics, setGraphics] = useState('ultra');
  const [activeGraphics, setActiveGraphics] = useState(null);
  const [sound, setSound] = useState(true);
  const [voice, setVoice] = useState(true);
  const [hud, setHud] = useState(null);
  const [result, setResult] = useState(null);
  const [paused, setPaused] = useState(false);
  const [ready, setReady] = useState(false);
  const [runId, setRunId] = useState(0);
  const [locked, setLocked] = useState(false);
  const [level, setLevel] = useState(null);
  const [tip] = useState(() => Math.floor(Math.random() * 5));
  const [coarse] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches,
  );
  const L = ui();
  void lang; // re-render trigger for ui()

  const changeLang = useCallback((l) => {
    setLang(l);
    setLangState(l);
  }, []);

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
      onReady: () => setReady(true),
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
  }, [phase, difficulty, graphics, runId]);

  useEffect(() => {
    const g = gameRef.current;
    const el = wrapRef.current;
    if (!g || !el) return;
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
      const isLocked = !!document.pointerLockElement;
      setLocked(isLocked);
      if (!isLocked && !coarse) setPaused(true);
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
    setReady(false);
    // A fresh canvas per run: a WebGL context outlives its renderer, and
    // building a new renderer on a disposed one is asking for state leaks.
    setRunId((n) => n + 1);
    setPhase('play');
  }, []);

  const toMenu = useCallback(() => {
    setResult(null);
    setPaused(false);
    setPhase('menu');
    setTab('briefing');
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

  const settingsProps = { L, quality, setQuality, sound, setSound, voice, setVoice, lang, changeLang, graphics, setGraphics };

  /* ------------------------------------------------------------ */
  /* title                                                         */
  /* ------------------------------------------------------------ */

  if (phase === 'menu') {
    const tabs = [
      ['briefing', L.briefing],
      ['contract', L.contract],
      ['options', L.options],
      ['controls', L.controls],
    ];
    return (
      <div className="nct nct-title-screen">
        <div className="nct-backdrop" aria-hidden="true">
          <div className="nct-fog a" />
          <div className="nct-fog b" />
          <div className="nct-silhouette">
            <i className="lens" />
            <i className="lens" />
            <i className="lens" />
          </div>
          <div className="nct-scan" />
        </div>

        <header className="nct-brand">
          <h1 className="nct-logo" data-text="NOCTAMBULE">NOCTAMBULE</h1>
          <div className="nct-tagline">{L.tagline}</div>
        </header>

        <nav className="nct-nav">
          <button type="button" className="nct-cta" data-start onClick={beginRun}>
            <span>{L.goIn}</span>
            <small>{T(DIFFICULTY[difficulty].label)}</small>
          </button>
          {tabs.map(([k, label]) => (
            <button key={k} type="button" className="nct-nav-item" aria-current={tab === k} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
          {onExit && (
            <button type="button" className="nct-nav-item dim" onClick={onExit}>
              {L.leave}
            </button>
          )}
        </nav>

        <section className="nct-pane" key={`${tab}-${lang}`}>
          {tab === 'briefing' && (
            <div className="nct-brief">
              <p dangerouslySetInnerHTML={{ __html: L.brief1 }} />
              <p className="warn">{L.brief2}</p>
              <p dangerouslySetInnerHTML={{ __html: L.brief3 }} />
            </div>
          )}
          {tab === 'contract' && (
            <div className="nct-cards">
              {Object.entries(DIFFICULTY).map(([key, d]) => (
                <button key={key} type="button" className="nct-card" aria-pressed={difficulty === key} onClick={() => setDifficulty(key)}>
                  <b>{T(d.label)}</b>
                  <span>{T(d.blurb)}</span>
                </button>
              ))}
            </div>
          )}
          {tab === 'options' && <Settings {...settingsProps} />}
          {tab === 'controls' && (
            <div className="nct-keys">
              {L.controlsList.map(([k, v]) => (
                <div key={k}>
                  <kbd>{k}</kbd>
                  <span>{v}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <footer className="nct-foot">
          <span>Meridian Trust · 03:40</span>
          <span className="nct-lang">
            <button type="button" aria-pressed={lang === 'fr'} onClick={() => changeLang('fr')}>FR</button>
            <button type="button" aria-pressed={lang === 'en'} onClick={() => changeLang('en')}>EN</button>
          </span>
        </footer>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* in run                                                        */
  /* ------------------------------------------------------------ */

  const pr = hud?.predator;
  const hunting = pr?.hunting;
  const dangerOpacity = Math.min(0.9, Math.max(0, hud?.dread || 0) ** 1.6);

  return (
    <div className="nct" ref={wrapRef}>
      {/* Keyed on mode and run: a canvas can only ever vend one context type,
          and each run gets a clean context. */}
      <canvas key={`${graphics}-${runId}`} ref={canvasRef} className="nct-canvas" onClick={grabPointer} />

      {!ready && phase === 'play' && (
        <div className="nct-loading">
          <div className="nct-logo small">NOCTAMBULE</div>
          <div className="nct-loadbar"><i /></div>
          <div className="nct-loading-label">{L.loading}</div>
          <p className="nct-tip">{L.loadingTips[tip]}</p>
        </div>
      )}

      <div className={`nct-hud ${ready ? 'in' : ''}`}>
        {hud?.inLocker && (
          <div className={`nct-locker ${hud.lockerWitnessed ? 'seen' : ''} ${activeGraphics === 'ultra' ? 'gpu' : ''}`} aria-hidden="true" />
        )}
        <div className="nct-danger" style={{ opacity: dangerOpacity }} />
        {!paused && <div className={`nct-reticle ${hud?.prompt ? 'focus' : ''}`} />}
        {hunting && <div className="nct-hunting">{L.itIsComing}</div>}

        {hud && (
          <>
            <div className="nct-block nct-topleft">
              <div className="nct-zone">{hud.zone || '—'}</div>
              <div className="nct-take">
                <span className="nct-big">
                  <span className={hud.items >= hud.needItems ? 'done' : ''}>{hud.items}</span>
                  <small>/{hud.needItems}</small>
                </span>
                <span className="nct-take-meta">
                  <span>{L.pieces}</span>
                  <span>
                    {L.data} <b className={hud.data >= hud.needData ? 'done' : ''}>{hud.data}/{hud.needData}</b> · ${(hud.value / 1000).toFixed(0)}k
                  </span>
                </span>
              </div>
              {hud.prize && (
                <div className={`nct-prize ${hud.prizeTaken ? 'done' : ''}`}>
                  <i /> {L.contractPiece} · {hud.prize}
                </div>
              )}
              <div className="nct-chips">
                {hud.hidden && <span className="nct-chip good">{L.hidden}</span>}
                {hud.strikes <= 1 && <span className="nct-chip warn">{L.lastStrike}</span>}
              </div>
            </div>

            <div className="nct-block nct-topright">
              <div className="nct-clock">{fmtTime(hud.time)}</div>
              <span className="nct-label">{L.heat}</span>
              <Meter kind="heat" value={hud.heat * 100} />
              {hud.cameraDetect > 0.02 && (
                <>
                  <span className="nct-label">{L.cameraLock}</span>
                  <Meter kind="detect" value={hud.cameraDetect * 100} />
                </>
              )}
              <div className="nct-sub">{L.bolts} ×{hud.noisemakers}</div>
            </div>

            <div className="nct-block nct-bottomleft">
              <div className="nct-vitals">
                <div>
                  <span className="nct-label">{L.stamina}</span>
                  <Meter kind="stam" value={hud.stamina} />
                </div>
                <div>
                  <span className="nct-label">{L.torch}</span>
                  <Meter kind="batt" value={hud.battery} />
                </div>
              </div>
              <div className="nct-chips">
                <span className={`nct-chip ${hud.flashlight ? 'warn' : ''}`}>{L.torch}</span>
                <span className={`nct-chip ${hud.crouching ? 'on' : ''}`}>{L.crouch}</span>
                <span className={`nct-chip ${hud.sprinting ? 'warn' : ''}`}>{L.sprint}</span>
              </div>
            </div>

            <div className="nct-block nct-bottomright">
              <span className="nct-label">Wren</span>
              <div className={`nct-wren ${hud.companion.state}`}>
                {L.wrenStates[hud.companion.state] || hud.companion.state}
              </div>
              {hud.companion.state === 'downed' && (
                <div className="nct-meter revive">
                  <i style={{ width: `${hud.companion.reviveProgress * 100}%` }} />
                </div>
              )}
              {hud.companion.active && (
                <div className="nct-orders">
                  <span className={hud.companion.order === 'follow' ? 'on' : ''}><kbd>1</kbd>{L.follow}</span>
                  <span className={hud.companion.order === 'hold' ? 'on' : ''}><kbd>2</kbd>{L.hold}</span>
                  <span><kbd>3</kbd>{L.distract}</span>
                </div>
              )}
              {hud.companion.bagged > 0 && <div className="nct-sub">{L.bagged(hud.companion.bagged)}</div>}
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

        {ready && !locked && !paused && !coarse && phase === 'play' && (
          <div className="nct-clickhint">{L.clickToPlay}</div>
        )}

        {coarse && !paused && phase === 'play' && (
          <div className="nct-touch">
            <button type="button" {...holdBtn('crouch')}>{L.touch.crouch}</button>
            <button type="button" {...holdBtn('sprint')}>{L.touch.run}</button>
            <button type="button" {...holdBtn('interact')}>{L.touch.use}</button>
            <button type="button" onClick={() => gameRef.current?.toggleFlashlight()}>{L.touch.torch}</button>
            <button type="button" onClick={() => gameRef.current?.throwNoisemaker()}>{L.touch.bolt}</button>
            <button
              type="button"
              onClick={() => {
                const g = gameRef.current;
                if (g) g.tablet = !g.tablet;
              }}
            >
              {L.touch.map}
            </button>
          </div>
        )}
      </div>

      {hud?.tablet && !paused && (
        <div className="nct-tablet">
          <div className="nct-tablet-frame">
            <div className="nct-tablet-head">
              <span>{L.floorplan}</span>
              <span>{fmtTime(hud.time)}</span>
            </div>
            <TabletMap level={level} hud={hud} />
            <div className="nct-legend">
              {L.legend.map((label, i) => (
                <span key={label} style={{ color: ['#e0a13a', '#5cffa8', '#c8a6ff', '#ff4d4d', '#fff'][i] }}>{label}</span>
              ))}
            </div>
          </div>
        </div>
      )}

      {paused && phase === 'play' && (
        <div className="nct-overlay">
          <div className="nct-dialog">
            <h2 className="nct-h2">{L.paused}</h2>
            <Settings {...settingsProps} inRun />
            <div className="nct-row muted">
              <span>{L.renderer}</span>
              <span>{activeGraphics === 'ultra' ? `three.js · WebGL2 · ${L.g3d}` : `Software · ${L.gRetro}`}</span>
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
                {L.resume}
              </button>
              <button type="button" className="nct-btn ghost" onClick={toMenu}>
                {L.abandon}
              </button>
            </div>
          </div>
        </div>
      )}

      {phase === 'over' && result && (
        <div className="nct-overlay solid">
          <div className="nct-dialog wide">
            <div className={`nct-verdict ${result.result === 'extracted' ? 'win' : 'lose'}`}>
              {result.result === 'extracted' ? L.clean : L.busted}
            </div>
            <p className="nct-lede">{result.result === 'extracted' ? L.winText : L.loseText}</p>
            {result.grade && result.grade.grade !== '—' && (
              <div className="nct-grade">
                <div className={`nct-grade-letter g-${result.grade.grade}`}>{result.grade.grade}</div>
                <div className="nct-grade-parts">
                  {result.grade.parts.map((p) => (
                    <div key={p.label}>
                      <span>{T(p.label)}</span>
                      <b className={p.pts < 0 ? 'neg' : ''}>{p.pts > 0 ? '+' : ''}{p.pts}</b>
                    </div>
                  ))}
                  <div className="total">
                    <span>{L.score}</span>
                    <b>{result.grade.score}</b>
                  </div>
                  {result.best && <div className="best">{result.best.isNew ? L.newBest : L.best(result.best.best)}</div>}
                </div>
              </div>
            )}
            <div className="nct-result-stats">
              <div>
                <b>{fmtTime(result.time)}</b>
                <span className="nct-label">{L.inside}</span>
              </div>
              <div>
                <b>{result.bag.items}</b>
                <span className="nct-label">{L.pieces}</span>
              </div>
              <div>
                <b>${(result.bag.value / 1000).toFixed(0)}k</b>
                <span className="nct-label">{L.value}</span>
              </div>
              <div>
                <b>{T(DIFFICULTY[result.difficulty]?.label)}</b>
                <span className="nct-label">{L.contract}</span>
              </div>
            </div>
            <div className="nct-actions">
              <button type="button" className="nct-btn" onClick={beginRun}>
                {L.again}
              </button>
              <button type="button" className="nct-btn ghost" onClick={toMenu}>
                {L.briefing}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
