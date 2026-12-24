// Un groupe d'onglets dont le fond est une ONDE qui se deplace.
//
// POURQUOI UNE ONDE PLUTOT QU'UNE PILULE. Une pilule qui glisse est une forme
// rigide qu'on deplace : elle arrive identique a elle-meme, et le trajet n'est
// qu'un changement de coordonnees. Ici le trace est RECALCULE a chaque image a
// partir d'un ressort : la crete traine au depart, s'aplatit a la vitesse, se
// couche dans le sens de sa course, depasse sa cible et se redresse. La forme
// est le resultat du mouvement, pas un objet qu'on promene.
//
// LE SOMMET EST UN PLATEAU, PAS UNE POINTE, et c'est ce qui rend l'onde
// utilisable. Un dome pur laisse les extremites du libelle sur ses pentes :
// elles sont encrees en blanc alors que l'onde est deja redescendue sous
// elles, et elles disparaissent sur le fond clair. Le plateau est MESURE sur
// le contenu de l'onglet actif, donc « Comptes client » obtient un sommet plus
// large que « Factures », et un libelle plus long un jour n'y changera rien.
//
// LE LIBELLE S'ENCRE, IL NE BASCULE PAS. Sa couleur suit la hauteur de l'onde
// juste au-dessous de lui : il blanchit pendant que la crete l'avale. En
// dessous de 55 % de couverture il reste gris — sans ce seuil, un voisin
// effleure par un flanc blanchirait a moitie sur du fond clair.
//
// RIEN ICI NE PEUT BLOQUER. Le clic change la valeur immediatement ; l'onde ne
// fait que suivre. En mouvement reduit elle se pose directement sur la cible,
// sans qu'aucune boucle ne demarre. Et si color-mix n'est pas connu du
// navigateur, l'encrage progressif tombe sur le comportement d'avant : blanc
// pour l'actif, gris pour les autres, au clic.
//
// AUCUN ETAT REACT PENDANT L'ANIMATION. La boucle ecrit directement dans le
// DOM — l'attribut d du trace et une propriete CSS par onglet. Soixante rendus
// React par seconde pour une valeur que personne d'autre ne lit couteraient
// cher et n'apporteraient rien.
//
// TOUT CE QUI MUTE TIENT DANS UN SEUL OBJET, `ctx`, et les fonctions qui s'en
// servent vivent HORS du composant. React interdit d'ecrire dans une
// reference pendant le rendu ; passer l'objet en argument evite d'avoir a
// capturer quoi que ce soit, et supprime du meme coup toute question de
// fermeture perimee dans la boucle d'animation.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'

export interface OptionOnglet<T extends string> {
  val: T
  label: string
  icon?: ReactNode
  /** Infobulle facultative, pour un libelle qui ne dit pas tout. */
  title?: string
  /** Compteur affiche a droite du libelle, dans une pastille qui s'encre
   *  avec l'onde. Il entre dans la MESURE du contenu, donc le plateau de la
   *  crete s'elargit pour le couvrir aussi : rien a regler quand un compteur
   *  passe de 9 a 147. */
  badge?: ReactNode
  /** Pastille libre, rendue TELLE QUELLE. Pour un signe dont la couleur porte
   *  un sens que le gris neutre du badge effacerait — un point orange qui dit
   *  « il y a quelque chose ici », un compteur rouge d'anomalies. */
  indicateur?: ReactNode
}

interface Props<T extends string> {
  options: OptionOnglet<T>[]
  valeur: T
  onChange: (v: T) => void
  /** « compacte » pour une barre secondaire dans une barre d'outils chargee,
   *  « large » pour une barre qui COMMANDE l'ecran et doit se lire comme un
   *  choix a faire plutot que comme un reglage de plus. */
  taille?: 'normale' | 'compacte' | 'large'
  /** « egale » donne a tous les onglets la largeur du plus large : une barre
   *  nette, qui convient a quatre libelles de longueurs voisines.
   *
   *  « contenu » les laisse a leur largeur propre. Indispensable des qu'un
   *  libelle est beaucoup plus long que les autres — sept onglets alignes sur
   *  « Autres virements percus » feraient une barre de 1 300 px.
   *
   *  « repartie » part de « contenu » et distribue le reste de la ligne a
   *  parts egales : chaque onglet garde sa largeur propre PLUS une part du
   *  surplus. C'est le mode d'une barre qui commande l'ecran — elle occupe sa
   *  ligne au lieu de laisser du vide a sa droite, sans pour autant aligner
   *  six libelles courts sur un long.
   *
   *  L'EGALITE N'EST PLUS UNE CONTRAINTE TECHNIQUE. Elle l'etait du temps ou
   *  la pilule se placait par fractions de la barre ; depuis que l'onde mesure
   *  chaque onglet, des largeurs differentes ne la genent plus du tout. C'est
   *  devenu un choix de mise en page, rien d'autre. */
  largeur?: 'egale' | 'contenu' | 'repartie'
  /** « onde » dessine la vague ; « pilule » un simple fond arrondi qui
   *  glisse. MEME MOTEUR DANS LES DEUX CAS — meme ressort, memes mesures,
   *  meme encrage du libelle, meme clavier. Seule la forme tracee change, et
   *  c'est volontaire : deux composants se seraient mis a deriver, et la
   *  vague a coute assez cher pour ne pas etre reimplementee a moitie.
   *
   *  La pilule ne prend NI l'aplatissement a la vitesse, NI la traine, NI la
   *  seconde onde : ces trois-la font la sensation d'eau. Une pilule qui
   *  s'ecraserait en glissant serait une vague ratee, pas une pilule. */
  forme?: 'onde' | 'pilule'
  className?: string
  /** Lu par les lecteurs d'ecran a la place d'un titre visible. */
  ariaLabel?: string
}

// Reglages arretes avec Clement le 2026-12-22, sur le prototype reglable.
const RAIDEUR = 160        // ce qui tire la crete vers sa cible
const AMORTI = 23          // ce qui la freine ; plus bas, elle oscillerait
const EVASEMENT = 0.65     // pente des flancs, en part d'un demi-onglet
const APLAT = 0.40         // de combien la crete s'ecrase a pleine vitesse
const TRAINE = 0.40        // allongement du flanc arriere
const EAU = 4              // epaisseur laissee au fond de la piste, en px
const VITESSE_REF = 2600   // px/s au-dela desquels l'aplatissement est maximal
const SEUIL_ENCRE = 0.55   // en deca, le libelle reste gris
// La seconde onde suit en transparence sur un ressort plus mou. C'est elle qui
// donne l'impression d'un volume d'eau plutot que d'une seule silhouette.
const MOU_RAIDEUR = RAIDEUR * 0.55
const MOU_AMORTI = AMORTI * 0.80

interface Ctx {
  toile: SVGSVGElement | null
  avant: SVGPathElement | null
  arriere: SVGPathElement | null
  boutons: (HTMLButtonElement | null)[]
  L: number; H: number
  centres: number[]; demis: number[]; contenus: number[]
  o1: { x: number; v: number }
  o2: { x: number; v: number }
  cible: number
  image: number | undefined
  dernier: number
  index: number
  /** Vrai tant que le premier rendu n'a pas eu lieu. A l'arrivee l'onde se
   *  pose sans animation : elle n'a pas de position precedente d'ou partir. */
  premier: boolean
  pilule: boolean
}

interface Geometrie { p: number; fG: number; fD: number; yB: number; yT: number; h: number; hMax: number }

function geometrie(c: Ctx, v: number): Geometrie {
  const hMax = Math.max(0, c.H - EAU)
  const rapide = Math.min(1, Math.abs(v) / VITESSE_REF)
  const h = hMax * (1 - APLAT * rapide)
  const flanc = Math.max(8, (c.demis[c.index] ?? 40) * EVASEMENT)
  const traine = flanc * TRAINE * Math.max(-1, Math.min(1, v / VITESSE_REF))
  return {
    p: (c.contenus[c.index] ?? 30) + 7,
    fG: Math.max(6, flanc + Math.max(0, traine)),
    fD: Math.max(6, flanc + Math.max(0, -traine)),
    yB: c.H - EAU,
    yT: c.H - EAU - h,
    h, hMax,
  }
}

/** 1 quand la crete est pile sur `a`, 0 quand elle atteint `b`. Sert a noyer
 *  progressivement un flanc exterieur a mesure qu'on gagne le bout de la barre. */
function part(a: number, b: number, x: number): number {
  if (a === b) return 1
  return Math.max(0, Math.min(1, (b - x) / (b - a)))
}

/** Un fond arrondi, centre sur la position du ressort, large comme l'onglet
 *  actif. Pas de flancs, pas d'aplatissement : il GLISSE, c'est tout.
 *
 *  Le rayon est plafonne a la demi-hauteur, sinon une piste basse donnerait
 *  des arcs qui se croisent et une forme en sablier.
 *
 *  Il est trace en path plutot qu'en <rect> pour tenir dans le meme attribut
 *  `d` que l'onde : une seule branche a l'affichage, aucun element a monter
 *  ou demonter quand la forme change. */
function tracerPilule(c: Ctx, x: number): string {
  const demi = Math.max(8, (c.demis[c.index] ?? 40) - 1)
  const h = Math.max(0, c.H)
  const r = Math.min(8, h / 2, demi)
  const g = x - demi, d = x + demi
  const f = (v: number) => v.toFixed(2)
  return `M ${f(g + r)} 0`
    + ` L ${f(d - r)} 0 A ${f(r)} ${f(r)} 0 0 1 ${f(d)} ${f(r)}`
    + ` L ${f(d)} ${f(h - r)} A ${f(r)} ${f(r)} 0 0 1 ${f(d - r)} ${f(h)}`
    + ` L ${f(g + r)} ${f(h)} A ${f(r)} ${f(r)} 0 0 1 ${f(g)} ${f(h - r)}`
    + ` L ${f(g)} ${f(r)} A ${f(r)} ${f(r)} 0 0 1 ${f(g + r)} 0 Z`
}

/** Un plateau encadre de deux flancs en cubique, ferme sur le bas de la piste.
 *  Les flancs sont dissymetriques quand l'onde va vite : l'arriere s'allonge,
 *  l'avant se redresse. C'est ce desequilibre qui fait lire une vague. */
function tracer(c: Ctx, x: number, v: number): string {
  const g = geometrie(c, v)
  const pg = x - g.p, pd = x + g.p
  const n = c.centres.length

  // AUX DEUX BOUTS, LE FLANC EXTERIEUR SE NOIE. Sur le premier onglet, la
  // pente de gauche descendait vers le bord et y laissait un coin clair :
  // l'onde avait l'air coupee au lieu de buter contre la paroi. Son pied
  // remonte donc a hauteur de crete et glisse jusqu'au bord — la cubique
  // s'aplatit alors en ligne droite, et la paroi est pleine.
  //
  // LA BASCULE EST PROGRESSIVE : elle suit la position reelle de la crete, et
  // non l'onglet selectionne. Sinon le remplissage apparaitrait d'un coup en
  // plein vol, alors que l'onde est encore au milieu de la barre.
  const pleinG = n > 1 ? part(c.centres[0], c.centres[1], x) : 1
  const pleinD = n > 1 ? part(c.centres[n - 1], c.centres[n - 2], x) : 1
  const yG = g.yB - (g.yB - g.yT) * pleinG
  const yD = g.yB - (g.yB - g.yT) * pleinD
  const bordG = -4, bordD = c.L + 4
  const og = (pg - g.fG) * (1 - pleinG) + bordG * pleinG
  const od = (pd + g.fD) * (1 - pleinD) + bordD * pleinD
  const debut = Math.min(bordG, og), fin = Math.max(bordD, od)

  const f = (val: number) => val.toFixed(2)
  return `M ${f(debut)} ${f(yG)}`
    + ` L ${f(og)} ${f(yG)}`
    + ` C ${f(og + g.fG * 0.48)} ${f(yG)} ${f(pg - g.fG * 0.48)} ${f(g.yT)} ${f(pg)} ${f(g.yT)}`
    + ` L ${f(pd)} ${f(g.yT)}`
    + ` C ${f(pd + g.fD * 0.48)} ${f(g.yT)} ${f(od - g.fD * 0.48)} ${f(yD)} ${f(od)} ${f(yD)}`
    + ` L ${f(fin)} ${f(yD)}`
    + ` L ${f(fin)} ${f(c.H + 4)} L ${f(debut)} ${f(c.H + 4)} Z`
}

/** Couverture de l'onde sous une abscisse : pleine sur le plateau, en cloche
 *  sur les flancs, et ecretee par le seuil pour ecarter les demi-teintes. */
function encrage(c: Ctx, xTexte: number, x: number, v: number): number {
  if (c.pilule) {
    // Blanc sous la pilule, gris dehors, avec quatre pixels de fondu sur le
    // bord. Une bascule franche ferait clignoter le libelle au passage du
    // bord ; quatre pixels suffisent a l'adoucir sans qu'on voie un degrade.
    const demi = Math.max(8, (c.demis[c.index] ?? 40) - 1)
    const hors = Math.abs(xTexte - x) - (demi - 4)
    if (hors <= 0) return 1
    if (hors >= 8) return 0
    return 1 - hors / 8
  }
  const g = geometrie(c, v)
  if (g.hMax <= 0) return 0
  const dx = xTexte - x
  const hors = Math.abs(dx) - g.p
  let couverture: number
  if (hors <= 0) couverture = g.h / g.hMax
  else {
    const flanc = dx < 0 ? g.fG : g.fD
    if (hors >= flanc) return 0
    couverture = ((1 + Math.cos((Math.PI * hors) / flanc)) / 2) * (g.h / g.hMax)
  }
  return Math.max(0, Math.min(1, (couverture - SEUIL_ENCRE) / (1 - SEUIL_ENCRE)))
}

function peindre(c: Ctx) {
  if (c.L <= 0 || c.H <= 0 || c.index < 0) return
  c.avant?.setAttribute('d', c.pilule ? tracerPilule(c, c.o1.x) : tracer(c, c.o1.x, c.o1.v))
  // La seconde onde n'existe qu'en mode onde : c'est elle qui donne le volume
  // d'eau, et deux pilules superposees ne feraient qu'un bord sale.
  c.arriere?.setAttribute('d', c.pilule ? '' : tracer(c, c.o2.x, c.o2.v))
  for (let j = 0; j < c.boutons.length; j++) {
    c.boutons[j]?.style.setProperty('--encrage', encrage(c, c.centres[j] ?? 0, c.o1.x, c.o1.v).toFixed(3))
  }
}

/** Trois mesures par onglet : son centre, sa demi-largeur — qui donne
 *  l'echelle des flancs — et la demi-largeur de son CONTENU, qui seule dit
 *  quelle portee doit etre a pleine hauteur. */
function mesurer(c: Ctx) {
  if (!c.toile) return
  const cadre = c.toile.getBoundingClientRect()
  const centres: number[] = [], demis: number[] = [], contenus: number[] = []
  for (const b of c.boutons) {
    if (!b) { centres.push(0); demis.push(40); contenus.push(30); continue }
    const r = b.getBoundingClientRect()
    const interieur = b.firstElementChild?.getBoundingClientRect()
    centres.push(r.left - cadre.left + r.width / 2)
    demis.push(r.width / 2)
    contenus.push((interieur?.width ?? r.width * 0.6) / 2)
  }
  c.L = cadre.width; c.H = cadre.height
  c.centres = centres; c.demis = demis; c.contenus = contenus
  c.toile.setAttribute('viewBox', `0 0 ${cadre.width.toFixed(1)} ${cadre.height.toFixed(1)}`)
  if (c.index >= 0) c.cible = centres[c.index] ?? 0
}

/** Recale l'onde sur sa cible sans animation. Sert a l'arrivee, au
 *  redimensionnement et en mouvement reduit. */
function poser(c: Ctx) {
  c.o1 = { x: c.cible, v: 0 }
  c.o2 = { x: c.cible, v: 0 }
  peindre(c)
}

export function OngletsGlissants<T extends string>({
  options, valeur, onChange, taille = 'normale', largeur = 'egale',
  forme = 'onde', className = '', ariaLabel,
}: Props<T>) {
  const index = options.findIndex(o => o.val === valeur)

  const ref = useRef<Ctx>({
    toile: null, avant: null, arriere: null, boutons: [],
    L: 0, H: 0, centres: [], demis: [], contenus: [],
    o1: { x: 0, v: 0 }, o2: { x: 0, v: 0 },
    cible: 0, image: undefined, dernier: 0, index: 0, premier: true,
    pilule: forme === 'pilule',
  })

  // Sans tableau de dependances : la mesure tourne apres chaque rendu, ce qui
  // coute quatre getBoundingClientRect et garantit que la crete suit un
  // libelle qui change. La boucle d'animation ne provoquant aucun rendu, elle
  // ne declenche jamais cette mesure.
  useLayoutEffect(() => {
    const c = ref.current
    // CET EFFET S'EXECUTE AVANT CELUI QUI LANCE LE RESSORT — c'est la regle de
    // React, les effets de mise en page passent devant. Donc s'il recalait
    // l'onde a chaque fois, il la poserait sur l'arrivee AVANT que le ressort
    // ne demarre : celui-ci n'aurait plus rien a animer, s'arreterait a la
    // premiere image, et le fond sauterait d'un onglet a l'autre. C'etait le
    // cas, et c'est exactement ce qu'on voyait.
    //
    // Sur un CHANGEMENT D'ONGLET, on laisse donc l'onde ou elle est : c'est de
    // la qu'elle doit partir. Le recalage ne sert qu'aux autres cas — premier
    // rendu, police qui arrive, fenetre redimensionnee — ou la cible a bouge
    // sans qu'on ait rien clique.
    const changementDOnglet = !c.premier && c.index !== index
    // La forme est relue ICI et non pendant le rendu : ecrire dans une ref
    // pendant le rendu est interdit par React, et eslint le refuse. La valeur
    // initiale est posee a la creation de la ref, donc la toute premiere
    // peinture a deja la bonne.
    c.pilule = forme === 'pilule'
    c.index = index
    // Le tableau de boutons est rempli par des rappels de ref, qui ne vident
    // rien quand la liste raccourcit. On le coupe a la bonne longueur, sinon
    // la peinture ecrirait sur des noeuds demontes.
    c.boutons.length = options.length
    mesurer(c)
    if (!changementDOnglet && c.image === undefined) poser(c)
    c.premier = false
  })

  // Les largeurs bougent quand la police arrive : sans ce reobservateur, la
  // crete resterait calee sur les mesures faites avec la police de repli.
  useEffect(() => {
    const c = ref.current
    if (!c.toile || typeof ResizeObserver === 'undefined') return
    const obs = new ResizeObserver(() => {
      mesurer(c)
      if (c.image === undefined) poser(c)
    })
    obs.observe(c.toile)
    return () => obs.disconnect()
  }, [])

  // ── Le ressort ──────────────────────────────────────────────────────────
  // Pas fixe de 1/120 s : un pas variable rend un ressort instable des que
  // l'onglet rame, et il se mettrait a osciller sans raison visible.
  useEffect(() => {
    const c = ref.current
    if (index < 0) return
    c.cible = c.centres[index] ?? c.cible

    if (typeof window !== 'undefined'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      poser(c)
      return
    }

    const avancer = (o: { x: number; v: number }, dt: number, k: number, a: number) => {
      let reste = dt
      while (reste > 0) {
        const p = Math.min(1 / 120, reste)
        o.v += (-k * (o.x - c.cible) - a * o.v) * p
        o.x += o.v * p
        reste -= p
      }
    }

    const boucle = (horodatage: number) => {
      const dt = Math.min(0.05, (horodatage - c.dernier) / 1000 || 0.016)
      c.dernier = horodatage
      avancer(c.o1, dt, RAIDEUR, AMORTI)
      avancer(c.o2, dt, MOU_RAIDEUR, MOU_AMORTI)
      peindre(c)

      const pose = Math.abs(c.o1.x - c.cible) < 0.25 && Math.abs(c.o1.v) < 2
        && Math.abs(c.o2.x - c.cible) < 0.25 && Math.abs(c.o2.v) < 2
      if (pose) {
        // On se cale exactement et on rend la main : une boucle qui tourne
        // pour des dixiemes de pixel ne montre rien et consomme pour rien.
        poser(c)
        c.image = undefined
        return
      }
      c.image = requestAnimationFrame(boucle)
    }

    if (c.image === undefined) {
      c.dernier = performance.now()
      c.image = requestAnimationFrame(boucle)
    }
    return () => {
      if (c.image !== undefined) cancelAnimationFrame(c.image)
      c.image = undefined
    }
  }, [index])

  // Aucune option : on ne dessine rien. Les hooks ci-dessus ont tous ete
  // appeles, donc leur nombre ne depend pas de ce retour.
  if (options.length === 0) return null

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      // UNE GRILLE, ET NON UN FLEX. En flex, `flex: 1 1 0` ne donne pas des
      // colonnes egales : `min-width` vaut `auto`, donc l'onglet le plus large
      // est plancheé a la largeur de son texte pendant que les autres se
      // partagent le reste. `grid-auto-columns: 1fr` dans une grille a largeur
      // automatique donne a TOUTES les colonnes la taille de la plus large.
      //
      // 1fr et non minmax(0, 1fr) : l'utilitaire Tailwind auto-cols-fr produit
      // le second, qui autorise une colonne a passer SOUS la largeur de son
      // texte — le libelle serait alors rogne.
      //
      // « repartie » passe en flex de niveau bloc pour pouvoir grandir dans la
      // ligne qui l'accueille ; « contenu » reste en inline-flex et s'ajuste a
      // ses onglets.
      style={largeur === 'egale' ? { gridAutoFlow: 'column', gridAutoColumns: '1fr' } : undefined}
      className={`onglets-onde relative bg-white border border-gray-200 rounded-lg p-1 gap-0 ${
        largeur === 'egale' ? 'inline-grid' : largeur === 'repartie' ? 'flex' : 'inline-flex'
      } ${className}`}
    >
      <span aria-hidden className="absolute inset-1 rounded-md overflow-hidden pointer-events-none">
        <svg
          ref={el => { ref.current.toile = el }}
          preserveAspectRatio="none"
          className="block w-full h-full"
        >
          <path ref={el => { ref.current.arriere = el }} d="" className="fill-ockham-teal opacity-30" />
          <path ref={el => { ref.current.avant = el }} d="" className="fill-ockham-teal" />
        </svg>
      </span>
      {options.map((o, i) => {
        const actif = o.val === valeur
        return (
          <button
            key={o.val}
            ref={el => { ref.current.boutons[i] = el }}
            type="button"
            onClick={() => onChange(o.val)}
            title={o.title}
            aria-pressed={actif}
            // Les couleurs ecrites ici sont le REPLI : si color-mix n'est pas
            // connu, la regle .onglets-onde de index.css ne s'applique pas et
            // on retrouve exactement le comportement d'avant — blanc pour
            // l'actif, gris pour les autres, au clic.
            // PAS DE transition-colors ICI. La couleur est reecrite a chaque
            // image par la boucle : une transition par-dessus relancerait son
            // chrono soixante fois par seconde, et le libelle trainerait
            // derriere l'onde au lieu de s'encrer avec elle.
            className={`onglet-onde relative z-[1] flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-semibold cursor-pointer ${
              taille === 'compacte' ? 'px-2.5 py-1.5 text-[11px]'
                : taille === 'large' ? 'px-4 py-2.5 text-[12.5px]'
                : 'px-4 py-1.5 text-xs'
            } ${
              // GROW SANS BASE A ZERO. `grow basis-auto` laisse a l'onglet sa
              // largeur de contenu et lui ajoute une part egale du reste.
              // `flex-1` ramenerait la base a 0 et on retomberait sur des
              // colonnes egales, ou « Autres virements percus » dicterait sa
              // largeur a tous les autres.
              largeur === 'repartie' ? 'grow basis-auto' : ''
            } ${actif ? 'text-white' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {/* Un seul enfant, et c'est LUI que la mesure prend pour calibrer
                le plateau de la crete : il doit epouser le contenu, pas le
                remplissage du bouton. */}
            <span className="inline-flex items-center gap-1.5">
              {o.icon}
              {o.label}
              {o.badge !== undefined && (
                <span className="pastille-onde text-[10px] font-bold px-1.5 py-0.5 rounded-full">
                  {o.badge}
                </span>
              )}
              {o.indicateur}
            </span>
          </button>
        )
      })}
    </div>
  )
}
