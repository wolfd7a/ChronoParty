/**
 * Localisation.
 *
 * The simulation writes its lines in English, as it always has; translation
 * happens at the boundary — when a line becomes a HUD message, a prompt, a
 * subtitle or speech. That keeps the engine readable and means one table is
 * the whole of the French build. Templated lines are matched by pattern, and
 * the names inside them (loot, rooms) are translated recursively.
 */

const LANGS = ['fr', 'en'];
let lang = 'fr';

export function detectLang() {
  try {
    const saved = localStorage.getItem('noctambule.lang');
    if (LANGS.includes(saved)) return saved;
  } catch {
    /* storage can be blocked */
  }
  const nav = (typeof navigator !== 'undefined' && navigator.language) || 'fr';
  return nav.toLowerCase().startsWith('en') ? 'en' : 'fr';
}

export function setLang(l) {
  lang = LANGS.includes(l) ? l : 'fr';
  try {
    localStorage.setItem('noctambule.lang', lang);
  } catch {
    /* ignore */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

export const getLang = () => lang;
/** BCP-47 tag for speech synthesis. */
export const speechLang = () => (lang === 'fr' ? 'fr-FR' : 'en-GB');

/* ------------------------------------------------------------------ */
/* names                                                               */
/* ------------------------------------------------------------------ */

const NAMES = {
  // rooms
  'Loading Dock': 'Quai de chargement',
  'Main Lobby': 'Hall principal',
  'Executive Offices': 'Direction',
  Vault: 'Salle des coffres',
  'Teller Hall': 'Salle des guichets',
  'Server Room': 'Salle des serveurs',
  'Security Office': 'Poste de sécurité',
  'Records Archive': 'Archives',
  'Fire Stairwell': 'Escalier de secours',
  'West Service Shaft': 'Gaine de service ouest',
  'Central Corridor': 'Couloir central',
  'East Corridor': 'Couloir est',
  'North Corridor': 'Couloir nord',
  'South Corridor': 'Couloir sud',
  'Sub-level Access': 'Accès sous-sol',
  // loot
  'Banded cash': 'Liasses de billets',
  'Bearer bonds': 'Obligations au porteur',
  'Bullion bar': "Lingots d'or",
  'Till cassette': 'Cassette de caisse',
  'Client ledger': 'Registre clients',
  'Wire records': 'Relevés de virements',
  'Key material': 'Clés de chiffrement',
  'Board minutes': 'PV du conseil',
  'Petty cash': 'Caisse de la direction',
  'Deed archive': 'Actes notariés',
  'Escrow box': 'Coffret séquestre',
  // misc
  'Security terminal': 'Terminal de sécurité',
  Locker: 'Casier',
  Wren: 'Wren',
  'Fire stairwell': 'Escalier de secours',
  // difficulty
  Rookie: 'Débutant',
  Professional: 'Professionnel',
  'Urban Legend': 'Légende urbaine',
};

/* ------------------------------------------------------------------ */
/* exact lines                                                         */
/* ------------------------------------------------------------------ */

const LINES = {
  // difficulty blurbs
  'It wakes late and loses you easily. Two strikes.': 'Il se réveille tard et vous perd facilement. Deux chances.',
  'It is already awake. It does not get bored. Two strikes.': 'Il est déjà éveillé. Il ne se lasse jamais. Deux chances.',
  'It knew you were coming. One strike.': 'Il savait que vous viendriez. Une seule chance.',

  // messages
  'Meridian Trust. Six pieces minimum, two of them data.': 'Meridian Trust. Six pièces minimum, dont deux de données.',
  'Get to the fire stairwell when you have them.': "Rejoignez l'escalier de secours une fois le compte atteint.",
  'Detail reduced to hold the frame rate.': 'Détails réduits pour tenir la fluidité.',
  'Wren is gone. You are on your own now.': 'Wren a disparu. Vous êtes seul, maintenant.',
  'Wren is down. Hold [E] over her to bring her round.': 'Wren est à terre. Maintenez [E] près d’elle pour la relever.',
  'Torch is dead. Let it cool.': 'Lampe à plat. Laissez-la refroidir.',
  'It saw you get in.': 'Il vous a vu entrer.',
  'Inside. Hold still.': 'À l’intérieur. Ne bougez plus.',
  '[E] Step out': '[E] Sortir',
  'Camera feed cut. That will be noticed.': 'Flux caméra coupé. Ça ne passera pas inaperçu.',
  'Wren is back on her feet.': 'Wren est de nouveau debout.',
  '[E] Hide in the locker': '[E] Se cacher dans le casier',
  'Hold [E] — cut the camera feed': 'Maintenir [E] — couper les caméras',
  'Hold [E] — get her up': 'Maintenir [E] — la relever',
  '[E] Get out': '[E] Sortir du bâtiment',
  'Not enough. The fence wants six, two of them data.': 'Pas assez. Le receleur en veut six, dont deux de données.',
  'That is the one the client wanted.': 'C’est celle que le client voulait.',
  'Not enough to walk away with. Go back in.': 'Pas de quoi partir. Retournez-y.',
  'Battery is flat.': 'Batterie vide.',
  'Thrown.': 'Lancé.',
  'It has seen you.': 'Il vous a vu.',
  'It stopped. It is listening.': 'Il s’est arrêté. Il écoute.',
  'Something is moving above the ceiling.': 'Quelque chose bouge au-dessus du plafond.',
  'It came through the ceiling.': 'Il est passé par le plafond.',
  'Drone has eyes on you.': 'Un drone vous a repéré.',
  'Camera flagged you.': 'Une caméra vous a signalé.',
  'A locker door is wrenched open nearby.': 'Une porte de casier est arrachée tout près.',
  'You wake up at the dock. The bag is gone. Everything is back where it was.':
    'Vous vous réveillez au quai. Le sac a disparu. Tout est revenu à sa place.',

  // Wren — barks
  'It is on you. Move, move.': 'Il est sur toi. Bouge, bouge.',
  'Run. Do not look back.': 'Cours. Ne te retourne pas.',
  'It has you. Break the line.': 'Il te tient. Casse la ligne de vue.',
  'Above you. Above you.': 'Au-dessus de toi. Au-dessus !',
  'Ceiling. Get out from under it.': 'Le plafond. Sors de là-dessous.',
  'It is close. Kill the light.': 'Il est proche. Éteins ta lampe.',
  'Stop. It is right there.': 'Stop. Il est juste là.',
  'Do not move. Let it pass.': 'Ne bouge pas. Laisse-le passer.',
  'Your torch. It can see that from the far end.': 'Ta lampe. Il la voit depuis l’autre bout.',
  'You are lit up like a shop window. Get to the dark.': 'Tu es éclairé comme une vitrine. Va dans le noir.',
  'Drone. Hold still.': 'Drone. Pas un geste.',
  'Machine coming. Wait.': 'La machine arrive. Attends.',
  'Camera is sweeping you. Move out of the arc.': 'La caméra te balaie. Sors de son champ.',
  'Every step you take running, it hears.': 'Chaque pas que tu cours, il l’entend.',
  'That is the six. Stairwell. We are done here.': 'Ça fait six. L’escalier. On a fini ici.',
  'One more piece.': 'Encore une pièce.',
  'We are burning clock.': 'On perd du temps.',
  'Whatever you are thinking about, think faster.': 'Quoi que tu penses, pense plus vite.',
  'Holding.': 'Je ne bouge pas.',
  'I am not moving.': 'Je reste là.',
  'On you.': 'Je te suis.',
  'Right behind you.': 'Juste derrière toi.',
  'Nowhere to draw it to. Not from here.': 'Nulle part où l’attirer. Pas d’ici.',
  'Going loud. Do not waste it.': 'Je fais du bruit. Ne gâche pas ça.',
  'Pulling it off you. Move.': 'Je l’éloigne de toi. Bouge.',
  'It got me — go, go!': 'Il m’a eue — file, file !',
  'I am down. Do not come back for me.': 'Je suis à terre. Ne reviens pas me chercher.',
  'I owe you. Move.': 'Je te dois une fière chandelle. Avance.',
  'Up. I am up.': 'Debout. Je suis debout.',
  'They have got her. You are on your own.': 'Il l’a eue. Tu es seul.',
  'Got one.': 'J’en ai une.',
  'In the bag.': 'Dans le sac.',
  'That is mine.': 'Celle-là est à moi.',
  'Go. I am right behind you.': 'Vas-y. Je suis juste derrière.',
  'Good. Do not breathe.': 'Bien. Ne respire plus.',
  'Stay in there until I say.': 'Reste là-dedans jusqu’à ce que je te dise.',
  'It cannot see you. Do not move.': 'Il ne te voit pas. Ne bouge pas.',
  'Six pieces, two of them data. I will call what I see.': 'Six pièces, dont deux de données. Je te signale ce que je vois.',

  // score parts
  'The take': 'Butin',
  Unseen: 'Discrétion',
  Clock: 'Chrono',
  Caught: 'Capturé',
  'Left Wren': 'Wren abandonnée',
};

/* ------------------------------------------------------------------ */
/* patterns                                                            */
/* ------------------------------------------------------------------ */

const name = (s) => {
  if (lang === 'en') return s;
  if (NAMES[s]) return NAMES[s];
  const k = Object.keys(NAMES).find((n) => n.toLowerCase() === s.toLowerCase());
  return k ? NAMES[k] : s;
};

const PATTERNS = [
  [/^The client pays triple for the (.+)\.$/, (m) => `Le client paie le triple pour : ${name(m[1])}.`],
  [/^\[E\] Take — (.+)$/, (m) => `[E] Prendre — ${name(m[1])}`],
  [/^Wren bagged: (.+) {2}\((\d+)\/(\d+)\)$/, (m) => `Wren a pris : ${name(m[1])}  (${m[2]}/${m[3]})`],
  [/^Bagged: (.+) {2}\((\d+)\/(\d+)\)$/, (m) => `Dans le sac : ${name(m[1])}  (${m[2]}/${m[3]})`],
  [/^(\d+) strikes? left\.$/, (m) => (m[1] === '1' ? 'Plus qu’une chance.' : `${m[1]} chances restantes.`)],
  [/^(\d+) more to go\.$/, (m) => `Encore ${m[1]}.`],
  [/^(I see|Got eyes on|Spotted) (.+) over here\.$/, (m) => `${{ 'I see': 'Je vois', 'Got eyes on': 'J’ai repéré', Spotted: 'Repéré' }[m[1]]} : ${name(m[2]).toLowerCase()}, par ici.`],
  [/^Contract ×(.+)$/, (m) => `Contrat ×${m[1]}`],
];

/** Translate a line or a name the engine produced. */
export function T(s) {
  if (s == null || lang === 'en') return s;
  if (LINES[s]) return LINES[s];
  if (NAMES[s]) return NAMES[s];
  for (const [re, fn] of PATTERNS) {
    const m = s.match(re);
    if (m) return fn(m);
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* interface strings                                                   */
/* ------------------------------------------------------------------ */

const UI = {
  fr: {
    tagline: 'Infiltration · Braquage · Épouvante',
    newRun: 'Infiltration',
    contract: 'Contrat',
    options: 'Options',
    controls: 'Commandes',
    briefing: 'Briefing',
    back: 'Retour',
    goIn: 'Entrer',
    loading: 'Préparation du bâtiment',
    loadingTips: [
      'Il est plus rapide que vous. Ne courez pas : cassez la ligne de vue.',
      'La lumière est une mécanique. Le hall est l’endroit le plus dangereux du bâtiment.',
      'Un casier est un pari. S’il vous voit y entrer, il viendra vous en sortir.',
      'Quand le plafond craque, vous avez une seconde. Lisez-la.',
      'Envoyez Wren faire du bruit ailleurs : c’est le seul moyen de le déplacer.',
    ],
    brief1:
      'Meridian Trust, 03 h 40. Les assureurs de la banque gardent quelque chose sous contrat pour les nuits comme celle-ci — les équipes de nuit l’appellent <b>le Veilleur</b>. Sortez <b>six pièces</b> du bâtiment, dont <b>deux de données</b>, et rejoignez l’escalier de secours.',
    brief2: 'Il court plus vite que vous. Vous ne le distancerez pas. Cassez la ligne de vue, éteignez la lampe, accroupissez-vous, laissez-le perdre le fil.',
    brief3:
      '<b>Wren</b> est sur le coup avec vous. Elle signale ce qu’elle voit, ramasse ce qu’elle croise et se fige quand il approche. Envoyez-la faire du bruit ailleurs : il ira voir. S’il l’attrape et que vous la laissez, il reviendra pour elle.',
    graphics: 'Rendu',
    g3d: 'Cinématique 3D',
    g3dBlurb: 'Géométrie réelle, PBR, ombres de la lampe, GTAO, bloom, adaptation de l’œil.',
    gRetro: 'Rétro',
    gRetroBlurb: 'Le raycaster logiciel d’origine. Gros pixels, tourne partout.',
    detail: 'Qualité',
    qLow: 'Basse',
    qHigh: 'Haute',
    qUltra: 'Ultra',
    sound: 'Son',
    voice: 'Voix de Wren',
    voiceOn: 'Voix',
    voiceOff: 'Sous-titres seuls',
    language: 'Langue',
    on: 'Oui',
    off: 'Non',
    paused: 'Pause',
    resume: 'Reprendre',
    abandon: 'Abandonner',
    renderer: 'Moteur',
    take: 'Butin',
    pieces: 'pièces',
    data: 'données',
    contractPiece: 'contrat',
    hidden: 'Caché',
    lastStrike: 'Dernière chance',
    clock: 'Chrono',
    heat: 'Alerte',
    cameraLock: 'Verrou caméra',
    bolts: 'boulons',
    stamina: 'Endurance',
    torch: 'Lampe',
    crouch: 'Accroupi',
    sprint: 'Sprint',
    itIsComing: 'Il arrive',
    wrenStates: { follow: 'Avec toi', hold: 'En position', scout: 'Éclaireuse', hide: 'Figée', distract: 'Diversion', downed: 'À terre', gone: 'Disparue' },
    follow: 'suivre',
    hold: 'attendre',
    distract: 'diversion',
    bagged: (n) => `elle a pris ${n}`,
    floorplan: 'Meridian Trust — plan',
    legend: ['argent', 'données / sortie', 'casier', 'secteur de contact', 'vous'],
    clean: 'Propre',
    busted: 'Arrêté',
    winText: 'Vous avez atteint l’escalier. Personne ne cherche un visage que personne n’a vu.',
    loseText: 'Il ne vous a pas frappé très fort. Inutile : les sirènes étaient déjà proches.',
    score: 'Score',
    newBest: 'Nouveau record sur ce contrat',
    best: (b) => `Record : ${b}`,
    inside: 'à l’intérieur',
    value: 'valeur',
    again: 'Recommencer',
    leave: 'Quitter',
    touch: { crouch: 'Accroupi', run: 'Courir', use: 'Action', torch: 'Lampe', bolt: 'Boulon', map: 'Plan' },
    controlsList: [
      ['Z Q S D / W A S D', 'Se déplacer'],
      ['Souris', 'Regarder — cliquez pour capturer'],
      ['Maj', 'Sprinter (bruyant, épuisant)'],
      ['Ctrl / C', 'S’accroupir (silencieux, lent)'],
      ['F', 'Lampe — il voit la lumière'],
      ['E', 'Prendre · casier · maintenir pour pirater ou relever'],
      ['G', 'Lancer un boulon (leurre)'],
      ['1 2 3', 'Wren : suivre / attendre / diversion'],
      ['Tab', 'Tablette tactique'],
      ['Échap', 'Pause'],
    ],
    clickToPlay: 'Cliquez pour reprendre le contrôle',
  },
  en: {
    tagline: 'Stealth · Heist · Horror',
    newRun: 'Infiltrate',
    contract: 'Contract',
    options: 'Options',
    controls: 'Controls',
    briefing: 'Briefing',
    back: 'Back',
    goIn: 'Go in',
    loading: 'Preparing the building',
    loadingTips: [
      'It is faster than you. Do not run: break line of sight.',
      'Light is a mechanic. The lobby is the most dangerous room in the building.',
      'A locker is a bet. If it watched you get in, it will drag you out.',
      'When the ceiling groans you have one second. Read it.',
      'Send Wren to make noise elsewhere: the only way to move it off you.',
    ],
    brief1:
      'Meridian Trust, 03:40. The bank’s insurers keep something on retainer for nights like this — the night crews call it <b>the Warden</b>. Take <b>six pieces</b> out of the building, at least <b>two of them data</b>, and reach the fire stairwell.',
    brief2: 'It moves faster than you sprint. You will not outrun it. Break line of sight, kill your torch, crouch, and let it lose the thread.',
    brief3:
      '<b>Wren</b> is on the job with you. She calls what she sees, pockets anything she walks over, and freezes when it gets close. Send her to make noise elsewhere and it will go and look. If it catches her and you leave her, it comes back for her.',
    graphics: 'Renderer',
    g3d: 'Cinematic 3D',
    g3dBlurb: 'Real geometry, PBR, torch shadows, GTAO, bloom, eye adaptation.',
    gRetro: 'Retro',
    gRetroBlurb: 'The original software raycaster. Chunky pixels, runs on anything.',
    detail: 'Quality',
    qLow: 'Low',
    qHigh: 'High',
    qUltra: 'Ultra',
    sound: 'Sound',
    voice: 'Wren’s voice',
    voiceOn: 'Voice',
    voiceOff: 'Subtitles only',
    language: 'Language',
    on: 'On',
    off: 'Off',
    paused: 'Paused',
    resume: 'Resume',
    abandon: 'Abandon run',
    renderer: 'Renderer',
    take: 'The take',
    pieces: 'pieces',
    data: 'data',
    contractPiece: 'contract',
    hidden: 'Hidden',
    lastStrike: 'Last strike',
    clock: 'Clock',
    heat: 'Heat',
    cameraLock: 'Camera lock',
    bolts: 'bolts',
    stamina: 'Stamina',
    torch: 'Torch',
    crouch: 'Crouch',
    sprint: 'Sprint',
    itIsComing: 'It is coming',
    wrenStates: { follow: 'On you', hold: 'Holding', scout: 'Scouting', hide: 'Frozen', distract: 'Drawing it off', downed: 'Down', gone: 'Gone' },
    follow: 'follow',
    hold: 'hold',
    distract: 'distract',
    bagged: (n) => `she has bagged ${n}`,
    floorplan: 'Meridian Trust — floorplan',
    legend: ['cash', 'data / exit', 'locker', 'contact sector', 'you'],
    clean: 'Clean',
    busted: 'Busted',
    winText: 'You made the stairwell. Nobody is looking for a face nobody saw.',
    loseText: 'It did not hit you very hard. It did not have to — the sirens were already close.',
    score: 'Score',
    newBest: 'New best on this contract',
    best: (b) => `Best: ${b}`,
    inside: 'inside',
    value: 'value',
    again: 'Run it again',
    leave: 'Leave',
    touch: { crouch: 'Crouch', run: 'Run', use: 'Use', torch: 'Torch', bolt: 'Bolt', map: 'Map' },
    controlsList: [
      ['W A S D / Z Q S D', 'Move'],
      ['Mouse', 'Look — click to capture'],
      ['Shift', 'Sprint (loud, tiring)'],
      ['Ctrl / C', 'Crouch (quiet, slow)'],
      ['F', 'Torch — it sees the light'],
      ['E', 'Take · locker · hold to hack or revive'],
      ['G', 'Throw a bolt as a decoy'],
      ['1 2 3', 'Wren: follow / hold / distract'],
      ['Tab', 'Tactical tablet'],
      ['Esc', 'Pause'],
    ],
    clickToPlay: 'Click to take control',
  },
};

export const ui = () => UI[lang];
