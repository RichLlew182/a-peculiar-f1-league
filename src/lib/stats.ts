import { money } from './format'
import { driverName } from './names'
import type { ChipKey, Highlight, LeagueData } from './types'

const fmt = (n: number) => n.toLocaleString('en-GB')
const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : fmt(n))

export interface PlayerStats {
  name: string
  raceWins: number
  racesLed: number
  bestRace: { points: number; race: string } | null
  worstRace: { points: number; race: string } | null
  avgPerRace: number
  chipsUsed: number
}

export function playerStats(data: LeagueData): PlayerStats[] {
  return data.players.map((p) => {
    let raceWins = 0
    let racesLed = 0
    let best: PlayerStats['bestRace'] = null
    let worst: PlayerStats['worstRace'] = null
    let sum = 0
    let n = 0
    for (const r of data.completed) {
      const g = r.gains[p.name]
      if (g === undefined) continue
      sum += g
      n++
      if (!best || g > best.points) best = { points: g, race: r.name }
      if (!worst || g < worst.points) worst = { points: g, race: r.name }
      const top = Math.max(...Object.values(r.gains))
      if (g === top) raceWins++
      if (r.ranks[p.name] === 1) racesLed++
    }
    return {
      name: p.name,
      raceWins,
      racesLed,
      bestRace: best,
      worstRace: worst,
      avgPerRace: n ? sum / n : 0,
      chipsUsed: Object.values(p.chips).filter(Boolean).length,
    }
  })
}

/** Most-picked drivers and constructors across the league's current teams. */
export function ownership(data: LeagueData) {
  const count = (codes: string[]) => {
    const m = new Map<string, number>()
    for (const c of codes) m.set(c, (m.get(c) ?? 0) + 1)
    return [...m.entries()].map(([code, owners]) => ({ code, owners })).sort((a, b) => b.owners - a.owners)
  }
  return {
    drivers: count(data.players.flatMap((p) => p.drivers.map((d) => d.code))),
    constructors: count(data.players.flatMap((p) => p.constructors.map((c) => c.code))),
  }
}

/** Light-hearted awards, all worked out from the weekly scores and the current teams. */
export function awards(data: LeagueData): Highlight[] {
  const out: Highlight[] = []
  const done = data.completed
  if (done.length < 3) return out
  const names = data.players.map((p) => p.name)
  const join = (xs: string[]) => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const pickBest = <T,>(items: T[], score: (x: T) => number, dir: 1 | -1) => {
    if (items.length === 0) return []
    const best = Math.max(...items.map((x) => dir * score(x)))
    return items.filter((x) => dir * score(x) === best)
  }

  // Consistency: how much each player's weekly score swings around their own average
  const spread = names
    .map((name) => {
      const g = done.map((r) => r.gains[name]).filter((v): v is number => v !== undefined)
      const avg = g.reduce((a, b) => a + b, 0) / (g.length || 1)
      const sd = Math.sqrt(g.reduce((a, b) => a + (b - avg) ** 2, 0) / (g.length || 1))
      return { name, avg, sd: Math.round(sd) }
    })
    .filter((x) => x.sd > 0 || done.length > 0)
  const steady = pickBest(spread, (x) => x.sd, -1)
  if (steady.length) {
    out.push({
      id: 'award-consistent',
      label: 'Mr Consistent',
      value: `±${fmt(steady[0].sd)} pts`,
      detail: `${join(steady.map((x) => x.name))}: the smallest swings from week to week`,
      players: steady.map((x) => x.name),
    })
  }
  const wild = pickBest(spread, (x) => x.sd, 1)
  if (wild.length) {
    out.push({
      id: 'award-rollercoaster',
      label: 'The Rollercoaster',
      value: `±${fmt(wild[0].sd)} pts`,
      detail: `${join(wild.map((x) => x.name))}: the biggest swings from week to week`,
      players: wild.map((x) => x.name),
    })
  }

  // Always the bridesmaid: most weekends finishing second on the weekend score
  const seconds = new Map<string, number>()
  for (const r of done) {
    const vals = [...new Set(Object.values(r.gains))].sort((a, b) => b - a)
    if (vals.length < 2) continue
    for (const [player, g] of Object.entries(r.gains)) if (g === vals[1]) seconds.set(player, (seconds.get(player) ?? 0) + 1)
  }
  const bride = pickBest([...seconds.entries()], ([, c]) => c, 1)
  if (bride.length && bride[0][1] > 0) {
    out.push({
      id: 'award-bridesmaid',
      label: 'Always the bridesmaid',
      value: `${bride[0][1]} second places`,
      detail: `${join(bride.map(([n]) => n))}: most weekends as runner-up`,
      players: bride.map(([n]) => n),
    })
  }

  // Closest weekend between the top two scores
  let photo: { a: string; b: string; race: string; margin: number } | null = null
  for (const r of done) {
    const s = Object.entries(r.gains).sort((x, y) => y[1] - x[1])
    if (s.length < 2) continue
    const margin = s[0][1] - s[1][1]
    if (!photo || margin < photo.margin) photo = { a: s[0][0], b: s[1][0], race: r.name, margin }
  }
  if (photo) {
    out.push({
      id: 'award-photo-finish',
      label: 'Photo finish',
      value: photo.margin === 0 ? 'Dead heat' : `${fmt(photo.margin)} ${photo.margin === 1 ? 'pt' : 'pts'}`,
      detail: photo.margin === 0 ? `${photo.a} and ${photo.b} at ${photo.race}` : `${photo.a} beat ${photo.b} at ${photo.race}`,
      players: [photo.a, photo.b],
    })
  }

  // Biggest climb and fall in the standings from one race to the next
  const moves = done.flatMap((r) => Object.entries(r.moves ?? {}).map(([player, m]) => ({ player, m, race: r.name })))
  const up = pickBest(moves, (x) => x.m, 1)
  if (up.length && up[0].m > 0) {
    out.push({
      id: 'award-leap',
      label: 'Biggest leap',
      value: `${up[0].m} places`,
      detail: up.map((x) => `${x.player} at ${x.race}`).join(', '),
      players: up.map((x) => x.player),
    })
  }
  const down = pickBest(moves, (x) => x.m, -1)
  if (down.length && down[0].m < 0) {
    out.push({
      id: 'award-freefall',
      label: 'Free fall',
      value: `${-down[0].m} places`,
      detail: down.map((x) => `${x.player} at ${x.race}`).join(', '),
      players: down.map((x) => x.player),
    })
  }

  // Current teams: who picked what nobody else did, and who picked the most alike
  const picks = new Map(data.players.map((p) => [p.name, new Set([...p.drivers, ...p.constructors].map((x) => x.code))]))
  const owners = new Map<string, number>()
  for (const s of picks.values()) for (const c of s) owners.set(c, (owners.get(c) ?? 0) + 1)
  if (picks.size > 1) {
    const uniq = [...picks.entries()].map(([name, s]) => ({ name, k: [...s].filter((c) => owners.get(c) === 1).length }))
    const hip = pickBest(uniq, (x) => x.k, 1)
    if (hip.length && hip[0].k > 0) {
      out.push({
        id: 'award-hipster',
        label: 'The Hipster',
        value: `${hip[0].k} unique ${hip[0].k === 1 ? 'pick' : 'picks'}`,
        detail: `${join(hip.map((x) => x.name))}: picks nobody else has right now`,
        players: hip.map((x) => x.name),
      })
    }
    const pairs: { a: string; b: string; k: number }[] = []
    const list = [...picks.entries()]
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) pairs.push({ a: list[i][0], b: list[j][0], k: [...list[i][1]].filter((c) => list[j][1].has(c)).length })
    const twins = pickBest(pairs, (x) => x.k, 1)
    if (twins.length && twins[0].k > 0) {
      out.push({
        id: 'award-copycats',
        label: 'The Copycats',
        value: `${twins[0].k} of ${Math.max(...[...picks.values()].map((s) => s.size))} picks`,
        detail: twins.slice(0, 3).map((x) => `${x.a} and ${x.b}`).join(', ') + ': the most alike teams right now',
        players: twins.flatMap((x) => [x.a, x.b]),
      })
    }
  }

  out.push(...raceAwards(data))
  return out
}

/** Awards tied to a particular country's race. They appear once that race has been scored. */
function raceAwards(data: LeagueData): Highlight[] {
  const out: Highlight[] = []
  const done = data.completed
  const find = (key: string) => {
    const i = done.findIndex((r) => r.name.toLowerCase().includes(key))
    return i < 0 ? null : { race: done[i], prev: i > 0 ? done[i - 1] : null }
  }
  const top = <T,>(items: T[], score: (x: T) => number) => {
    if (items.length === 0) return []
    const best = Math.max(...items.map(score))
    return items.filter((x) => score(x) === best)
  }
  const names = (xs: string[]) => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const gainsOf = (r: { gains: Record<string, number> }) => Object.entries(r.gains)
  const movesOf = (r: { moves: Record<string, number> }) => Object.entries(r.moves ?? {})

  // Mexico, Day of the Dead: below-average the weekend before, then the biggest bounce back
  const mx = find('mexico')
  if (mx?.prev) {
    const prevGains = gainsOf(mx.prev)
    const avg = prevGains.reduce((s, [, g]) => s + g, 0) / (prevGains.length || 1)
    const risen = top(
      prevGains
        .filter(([p, g]) => g < avg && mx.race.gains[p] !== undefined)
        .map(([p, g]) => ({ p, before: g, now: mx.race.gains[p], jump: mx.race.gains[p] - g })),
      (x) => x.jump,
    )
    if (risen.length && risen[0].jump > 0) {
      out.push({
        id: 'award-race-mexico',
        label: 'Back from the dead · Mexico',
        value: `+${fmt(risen[0].jump)} pts`,
        detail: risen.map((x) => `${x.p}: ${fmt(x.before)} at ${mx.prev!.name}, then ${fmt(x.now)} in Mexico`).join('; '),
        players: risen.map((x) => x.p),
      })
    }
  }

  // Las Vegas: the jackpot
  const lv = find('las vegas')
  if (lv) {
    const win = top(gainsOf(lv.race), ([, g]) => g)
    if (win.length) {
      out.push({
        id: 'award-race-vegas',
        label: 'Jackpot · Las Vegas',
        value: `${fmt(win[0][1])} pts`,
        detail: `${names(win.map(([p]) => p))} hit the jackpot`,
        players: win.map(([p]) => p),
      })
    }
  }

  // Brazil: carnival, lots of people changing places
  const br = find('brazil')
  if (br) {
    const mv = movesOf(br.race)
    const changed = mv.filter(([, m]) => m !== 0).length
    const big = top(mv, ([, m]) => Math.abs(m))
    if (changed > 0 && big.length) {
      out.push({
        id: 'award-race-brazil',
        label: 'Carnival · Brazil',
        value: `${changed} of ${mv.length} moved`,
        detail: `Most movement: ${names(big.map(([p]) => p))} (${big[0][1] > 0 ? 'up' : 'down'} ${Math.abs(big[0][1])})`,
        players: big.map(([p]) => p),
      })
    }
  }

  // Monaco: no overtaking
  const mc = find('monaco')
  if (mc) {
    const mv = movesOf(mc.race)
    const changed = mv.filter(([, m]) => m !== 0).length
    out.push({
      id: 'award-race-monaco',
      label: 'Processional · Monaco',
      value: `${changed} of ${mv.length} moved`,
      detail: 'Hard to overtake round the streets',
      players: [],
    })
  }

  // Japan: rising sun, the biggest climb
  const jp = find('japan')
  if (jp) {
    const up = top(movesOf(jp.race), ([, m]) => m)
    if (up.length && up[0][1] > 0) {
      out.push({
        id: 'award-race-japan',
        label: 'Rising sun · Japan',
        value: `${up[0][1]} places`,
        detail: `${names(up.map(([p]) => p))} climbed the most`,
        players: up.map(([p]) => p),
      })
    }
  }

  // Great Britain: rain stopped play, the biggest drop
  const gb = find('great britain')
  if (gb) {
    const down = top(movesOf(gb.race), ([, m]) => -m)
    if (down.length && down[0][1] < 0) {
      out.push({
        id: 'award-race-britain',
        label: 'Rain stopped play · Great Britain',
        value: `${-down[0][1]} places`,
        detail: `${names(down.map(([p]) => p))} dropped the most`,
        players: down.map(([p]) => p),
      })
    }
  }

  // Abu Dhabi: the season finale
  const ad = find('abu dhabi')
  if (ad) {
    const win = top(gainsOf(ad.race), ([, g]) => g)
    if (win.length) {
      out.push({
        id: 'award-race-abudhabi',
        label: 'Season finale · Abu Dhabi',
        value: `${fmt(win[0][1])} pts`,
        detail: `${names(win.map(([p]) => p))} signed off with the best weekend`,
        players: win.map(([p]) => p),
      })
    }
  }

  return out
}

export function highlights(data: LeagueData): Highlight[] {
  const out: Highlight[] = []
  const done = data.completed
  if (done.length === 0) return out
  const stats = playerStats(data)

  // Best single race score
  let bestScore = { player: '', race: '', points: -Infinity }
  let worstScore = { player: '', race: '', points: Infinity }
  for (const r of done) {
    for (const [player, g] of Object.entries(r.gains)) {
      if (g > bestScore.points) bestScore = { player, race: r.name, points: g }
      if (g < worstScore.points) worstScore = { player, race: r.name, points: g }
    }
  }
  out.push({
    id: 'best-race',
    label: 'Best single race',
    value: `${fmt(bestScore.points)} pts`,
    detail: `${bestScore.player} at ${bestScore.race}`,
    players: [bestScore.player],
  })

  // Best single race with no chip played by that player at that race
  if (data.chipUses.length > 0) {
    let clean = { player: '', race: '', points: -Infinity }
    for (const r of done) {
      const aided = new Set(data.chipUses.filter((u) => sameRace(u.race, r.name)).map((u) => u.player))
      for (const [player, g] of Object.entries(r.gains)) {
        if (!aided.has(player) && g > clean.points) clean = { player, race: r.name, points: g }
      }
    }
    if (clean.points > -Infinity) {
      const same = done.flatMap((r) => {
        const aided = new Set(data.chipUses.filter((u) => sameRace(u.race, r.name)).map((u) => u.player))
        return Object.entries(r.gains)
          .filter(([player, g]) => !aided.has(player) && g === clean.points)
          .map(([player]) => ({ player, race: r.name }))
      })
      out.push({
        id: 'best-clean-race',
        label: 'Best single race with no chip',
        value: `${fmt(clean.points)} pts`,
        detail: same.map((x) => `${x.player} at ${x.race}`).join(', '),
        players: same.map((x) => x.player),
      })
    }
  }

  // Most race wins
  const wins = [...stats].sort((a, b) => b.raceWins - a.raceWins)
  if (wins[0] && wins[0].raceWins > 0) {
    const tied = wins.filter((s) => s.raceWins === wins[0].raceWins)
    out.push({
      id: 'race-wins',
      label: 'Most race wins (joint included)',
      value: `${wins[0].raceWins} of ${done.length}`,
      detail: tied.map((s) => s.name).join(', '),
      players: tied.map((s) => s.name),
    })
  }

  // Most weeks leading
  const led = [...stats].sort((a, b) => b.racesLed - a.racesLed)
  if (led[0] && led[0].racesLed > 0) {
    const tied = led.filter((s) => s.racesLed === led[0].racesLed)
    out.push({
      id: 'races-led',
      label: 'Most weeks in the lead',
      value: `${led[0].racesLed} races`,
      detail: tied.map((s) => s.name).join(', '),
      players: tied.map((s) => s.name),
    })
  }

  // Best average
  const avg = [...stats].sort((a, b) => b.avgPerRace - a.avgPerRace)[0]
  out.push({
    id: 'avg',
    label: 'Best average per race',
    value: `${Math.round(avg.avgPerRace)} pts`,
    detail: avg.name,
    players: [avg.name],
  })

  // Biggest climb in one race
  let climb = { player: '', race: '', places: 0, from: 0, to: 0 }
  for (const r of done) {
    for (const [player, move] of Object.entries(r.moves)) {
      if (move > climb.places) {
        climb = { player, race: r.name, places: move, from: r.ranks[player] + move, to: r.ranks[player] }
      }
    }
  }
  if (climb.places > 0) {
    out.push({
      id: 'climb',
      label: 'Biggest climb in one race',
      value: `${climb.places} places`,
      detail: `${climb.player} at ${climb.race} (${ord(climb.from)} to ${ord(climb.to)})`,
      players: [climb.player],
    })
  }

  // Most improved: position after the first race versus now
  if (done.length > 1) {
    const first = done[0]
    const last = done[done.length - 1]
    const moves = data.playerNames
      .filter((nm) => first.ranks[nm] !== undefined && last.ranks[nm] !== undefined)
      .map((nm) => ({ name: nm, from: first.ranks[nm], to: last.ranks[nm], places: first.ranks[nm] - last.ranks[nm] }))
      .sort((a, b) => b.places - a.places)
    if (moves.length > 0 && moves[0].places > 0) {
      const tied = moves.filter((m) => m.places === moves[0].places)
      out.push({
        id: 'most-improved',
        label: 'Most improved this season',
        value: `${moves[0].places} places`,
        detail: tied.map((m) => `${m.name}: ${ord(m.from)} after ${first.name} to ${ord(m.to)} now`).join('; '),
        players: tied.map((m) => m.name),
      })
    }
  }

  // Fall from grace: furthest drop from a player's best position this season to where they are now
  if (done.length > 1) {
    const last = done[done.length - 1]
    const falls = data.playerNames
      .filter((nm) => last.ranks[nm] !== undefined)
      .map((nm) => {
        let peak = { rank: Infinity, race: '' }
        for (const r of done) {
          const k = r.ranks[nm]
          if (k !== undefined && k < peak.rank) peak = { rank: k, race: r.name }
        }
        return { name: nm, peak, now: last.ranks[nm], places: last.ranks[nm] - peak.rank }
      })
      .sort((a, b) => b.places - a.places)
    if (falls.length > 0 && falls[0].places > 0) {
      const tied = falls.filter((f) => f.places === falls[0].places)
      out.push({
        id: 'fall-from-grace',
        label: 'Biggest fall from grace',
        value: `${falls[0].places} places`,
        detail: tied
          .map((f) => `${f.name}: ${ord(f.peak.rank)} after ${f.peak.race} to ${ord(f.now)} now`)
          .join('; '),
        players: tied.map((f) => f.name),
      })
    }
  }

  // Biggest lead over second place
  let lead = { race: '', by: -Infinity, player: '' }
  for (const r of done) {
    const sorted = Object.entries(r.totals).sort((a, b) => b[1] - a[1])
    if (sorted.length > 1) {
      const by = sorted[0][1] - sorted[1][1]
      if (by > lead.by) lead = { race: r.name, by, player: sorted[0][0] }
    }
  }
  if (lead.by > -Infinity) {
    out.push({
      id: 'biggest-lead',
      label: 'Biggest lead at the top',
      value: `${fmt(lead.by)} pts`,
      detail: `${lead.player} after ${lead.race}`,
      players: [lead.player],
    })
  }

  // Highest current budget (not for players whose Limitless chip makes the budget meaningless)
  const unlimited = unlimitedPlayers(data)
  const budgets = data.players.filter((p) => !unlimited.has(p.name) && Number.isFinite(p.budget))
  if (budgets.length > 0) {
    const top = Math.max(...budgets.map((p) => p.budget))
    const richest = budgets.filter((p) => p.budget === top)
    out.push({
      id: 'highest-budget',
      label: 'Highest budget',
      value: money(top),
      detail: richest.map((p) => p.name).join(', '),
      players: richest.map((p) => p.name),
    })
  }

  // Sprint specialist: best total across sprint weekends
  const sprints = done.filter((r) => r.sprint)
  if (sprints.length > 0) {
    const totals = data.playerNames.map((name) => ({
      name,
      pts: sprints.reduce((s, r) => s + (r.gains[name] ?? 0), 0),
    }))
    totals.sort((a, b) => b.pts - a.pts)
    out.push({
      id: 'sprint',
      label: 'Sprint weekend specialist',
      value: `${fmt(totals[0].pts)} pts`,
      detail: `${totals[0].name} across ${sprints.length} sprint weekends`,
      players: [totals[0].name],
    })
  }

  // Lowest score
  out.push({
    id: 'worst-race',
    label: 'Toughest weekend',
    value: `${fmt(worstScore.points)} pts`,
    detail: `${worstScore.player} at ${worstScore.race}`,
    players: [worstScore.player],
  })

  return out
}

export function ord(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

export { signed, fmt }

const sameRace = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const sgn = (n: number) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(Math.abs(n))}` : '0')
const joinNames = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

/** Facts about how chips were used, from the Chip Usage tab. Empty if there is no chip data. */
export function chipHighlights(data: LeagueData): Highlight[] {
  const out: Highlight[] = []
  if (data.chipUses.length === 0) return out

  const names: Record<ChipKey, string> = {
    LL: 'Limitless',
    WC: 'Wildcard',
    FF: 'Final Fix',
    AP: 'Autopilot',
    NN: 'No Negative',
    '3X': 'Extra DRS',
  }

  // How far a chip race score was ahead of (or behind) the best score by a player without that chip that weekend.
  const impact = (chip: ChipKey) =>
    data.chipUses
      .filter((u) => u.chip === chip)
      .flatMap((u) => {
        const race = data.completed.find((r) => sameRace(r.name, u.race))
        const points = race?.gains[u.player]
        if (!race || points === undefined) return []
        // Only players who didn't play the same chip that weekend count as rivals.
        const sameChip = new Set(
          data.chipUses.filter((x) => x.chip === chip && sameRace(x.race, race.name)).map((x) => x.player),
        )
        const rivals = Object.entries(race.gains).filter(([name]) => !sameChip.has(name))
        if (rivals.length === 0) return []
        const [, rivalPoints] = rivals.reduce((a, c) => (c[1] > a[1] ? c : a))
        const tied = rivals.filter(([, g]) => g === rivalPoints).map(([n]) => n)
        return [{ player: u.player, race: race.name, points, rival: tied, rivalPoints, margin: points - rivalPoints }]
      })

  const describe = (u: ReturnType<typeof impact>[number]) =>
    u.margin >= 0
      ? `${u.player} at ${u.race}: ${fmt(u.points)} pts, ${fmt(u.margin)} clear of the best score without the chip (${joinNames(u.rival)}, ${fmt(u.rivalPoints)})`
      : `${u.player} at ${u.race}: ${fmt(u.points)} pts, ${fmt(Math.abs(u.margin))} behind the best score without the chip (${joinNames(u.rival)}, ${fmt(u.rivalPoints)})`

  for (const chip of ['LL', '3X'] as const) {
    const uses = impact(chip)
    if (uses.length === 0) continue
    const best = Math.max(...uses.map((u) => u.margin))
    const topUses = uses.filter((u) => u.margin === best)
    out.push({
      chip,
      id: `best-${chip}`,
      label: `Best use of ${names[chip]}`,
      value: `${sgn(best)} pts`,
      detail: topUses.map(describe).join('; '),
      players: topUses.map((u) => u.player),
    })
    if (uses.length > 1) {
      const worst = Math.min(...uses.map((u) => u.margin))
      const lowUses = uses.filter((u) => u.margin === worst)
      out.push({
        chip,
        id: `worst-${chip}`,
        label: `Worst use of ${names[chip]}`,
        value: `${sgn(worst)} pts`,
        detail: lowUses.map(describe).join('; '),
        players: lowUses.map((u) => u.player),
      })
    }
  }

  // Most popular race for a chip
  for (const chip of ['LL', '3X', 'NN'] as const) {
    const counts = new Map<string, string[]>()
    for (const u of data.chipUses.filter((x) => x.chip === chip)) {
      counts.set(u.race, [...(counts.get(u.race) ?? []), u.player])
    }
    if (counts.size === 0) continue
    const top = Math.max(...[...counts.values()].map((v) => v.length))
    const races = [...counts.entries()].filter(([, v]) => v.length === top)
    out.push({
      chip,
      id: `popular-${chip}`,
      label: `Most popular ${names[chip]} race`,
      value: joinNames(races.map(([r]) => r)),
      detail: `${top} ${top === 1 ? 'player' : 'players'}${races.length > 1 ? ' each' : ''}`,
      players: races.flatMap(([, v]) => v),
    })
  }

  // Best and worst Final Fix use: points the replacement scored minus what the swapped-out driver would have.
  const swapsScored = data.chipUses.flatMap((u) =>
    u.chip === 'FF' && u.out && u.in && u.outPoints !== undefined && u.inPoints !== undefined
      ? [{ ...u, net: u.inPoints - u.outPoints, outPoints: u.outPoints, inPoints: u.inPoints }]
      : [],
  )
  const describeSwap = (u: (typeof swapsScored)[number]) =>
    `${u.player} at ${u.race}: swapped ${driverName(u.out as string)} (${fmt(u.outPoints)} pts) for ${driverName(u.in as string)} (${fmt(u.inPoints)} pts)`
  if (swapsScored.length > 0) {
    const best = Math.max(...swapsScored.map((u) => u.net))
    const topSwaps = swapsScored.filter((u) => u.net === best)
    out.push({
      chip: 'FF',
      id: 'best-FF',
      label: 'Best use of Final Fix',
      value: `${sgn(best)} pts`,
      detail: topSwaps.map(describeSwap).join('; '),
      players: topSwaps.map((u) => u.player),
    })
    if (swapsScored.length > 1) {
      const worst = Math.min(...swapsScored.map((u) => u.net))
      const lowSwaps = swapsScored.filter((u) => u.net === worst)
      out.push({
        chip: 'FF',
        id: 'worst-FF',
        label: 'Worst use of Final Fix',
        value: `${sgn(worst)} pts`,
        detail: lowSwaps.map(describeSwap).join('; '),
        players: lowSwaps.map((u) => u.player),
      })
    }
  }

  // Most common driver brought in with Final Fix
  const swaps = new Map<string, string[]>()
  for (const u of data.chipUses.filter((x) => x.chip === 'FF' && x.in)) {
    swaps.set(u.in as string, [...(swaps.get(u.in as string) ?? []), u.player])
  }
  if (swaps.size > 0) {
    const top = Math.max(...[...swaps.values()].map((v) => v.length))
    const picked = [...swaps.entries()].filter(([, v]) => v.length === top)
    out.push({
      chip: 'FF',
      id: 'ff-in',
      label: 'Favourite Final Fix signing',
      value: joinNames(picked.map(([code]) => driverName(code))),
      detail: `Brought in ${top} ${top === 1 ? 'time' : 'times'}${picked.length > 1 ? ' each' : ''}`,
      players: picked.flatMap(([, v]) => v),
    })
  }

  return out
}

/** Players whose Limitless chip is in play for the next unscored race, so their budget is unlimited. */
export function unlimitedPlayers(data: LeagueData): Set<string> {
  const next = data.races.find((r) => !r.complete)
  if (!next) return new Set()
  return new Set(
    data.chipUses.filter((u) => u.chip === 'LL' && sameRace(u.race, next.name)).map((u) => u.player),
  )
}

/** Consecutive latest races where each player beat the league average; only streaks of 3+ are returned. */
export function hotStreaks(data: LeagueData, minimum = 3): Map<string, number> {
  const out = new Map<string, number>()
  for (const name of data.playerNames) {
    let n = 0
    for (let i = data.completed.length - 1; i >= 0; i--) {
      const r = data.completed[i]
      const mine = r.gains[name]
      const all = Object.values(r.gains)
      if (mine === undefined || all.length === 0) break
      if (mine > all.reduce((a, b) => a + b, 0) / all.length) n++
      else break
    }
    if (n >= minimum) out.set(name, n)
  }
  return out
}
