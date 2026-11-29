import { useCallback, useEffect, useRef, useState } from 'react'
import { bundledFor, CURRENT_SEASON, getSeason } from './seasons'
import { parseLeague } from './parse'
import type { LeagueData } from './types'

/** How often to re-check the sheet while the tab is open. */
const POLL_MS = 5 * 60 * 1000
/** Don't re-check more often than this when the tab regains focus. */
const MIN_GAP_MS = 20 * 1000
const cacheKey = (season: string) => `f1-fantasy:csv:v2:${season}`

export type SourceState = 'snapshot' | 'cached' | 'live' | 'offline'

export interface LeagueState {
  data: LeagueData | null
  error: string | null
  source: SourceState
  checking: boolean
  lastChecked: Date | null
  /** when the data last actually differed from what was shown */
  lastUpdated: Date | null
  /** briefly true after a refresh brought in new data */
  justUpdated: boolean
  /** set while the sheet has some but not all scores for a race; the page keeps showing the last complete data */
  waiting: { race: string; scored: number; of: number } | null
  refresh: () => void
}

interface Raw {
  leaderboard: string
  history: string
  colours: string
  chips: string
}

function readCache(season: string, bundled: Raw): Raw | null {
  try {
    const v = localStorage.getItem(cacheKey(season))
    if (!v) return null
    const o = JSON.parse(v)
    return typeof o?.leaderboard === 'string' && typeof o?.history === 'string'
      ? { leaderboard: o.leaderboard, history: o.history, colours: typeof o.colours === 'string' ? o.colours : bundled.colours,
          chips: typeof o.chips === 'string' ? o.chips : bundled.chips,
        }
      : null
  } catch {
    return null
  }
}

function writeCache(season: string, raw: Raw) {
  try {
    localStorage.setItem(cacheKey(season), JSON.stringify(raw))
  } catch {
    /* storage unavailable: fine */
  }
}

async function fetchCsv(url: string): Promise<string> {
  // The extra query parameter sidesteps CDN/browser caching of the published CSV.
  const sep = url.includes('?') ? '&' : '?'
  const res = await fetch(`${url}${sep}_=${Date.now()}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  // A sign-in or error page comes back as HTML; never treat that as data.
  if (/^\s*<(!doctype|html)/i.test(text)) throw new Error('Sheet is not published as CSV')
  return text
}

function tryParse(raw: Raw): LeagueData | null {
  try {
    const d = parseLeague(raw.leaderboard, raw.history, raw.colours, raw.chips)
    return d.players.length > 0 ? d : null
  } catch {
    return null
  }
}

/** Live data for a season. Render with `key={season}` so switching season starts from a clean state. */
export function useLeagueData(seasonId: string = CURRENT_SEASON): LeagueState {
  const season = getSeason(seasonId)
  const sources = season.sources
  const bundled: Raw = bundledFor(season.id)
  const initial = useRef<{ raw: Raw; data: LeagueData | null; source: SourceState }>()
  if (!initial.current) {
    const cached = season.archived ? null : readCache(season.id, bundled)
    const cachedData = cached ? tryParse(cached) : null
    initial.current = cachedData
      ? { raw: cached as Raw, data: cachedData, source: 'cached' }
      : { raw: bundled, data: tryParse(bundled), source: 'snapshot' }
  }

  const [data, setData] = useState<LeagueData | null>(initial.current.data)
  const [source, setSource] = useState<SourceState>(initial.current.source)
  const [error, setError] = useState<string | null>(initial.current.data ? null : 'Could not read league data')
  const [checking, setChecking] = useState(false)
  const [lastChecked, setLastChecked] = useState<Date | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [justUpdated, setJustUpdated] = useState(false)
  const [waiting, setWaiting] = useState<LeagueState['waiting']>(null)

  const rawRef = useRef<Raw>(initial.current.raw)
  const inFlight = useRef(false)
  const lastRun = useRef(0)

  const check = useCallback(async (force = false) => {
    if (inFlight.current) return
    if (!force && Date.now() - lastRun.current < MIN_GAP_MS) return
    inFlight.current = true
    lastRun.current = Date.now()
    setChecking(true)
    try {
      const [leaderboard, history, colours, chips] = await Promise.all([
        fetchCsv(sources.leaderboard),
        fetchCsv(sources.history),
        // Colours are optional: if that tab can't be read, keep the ones we already have.
        fetchCsv(sources.colours).catch(() => rawRef.current.colours),
        fetchCsv(sources.chips).catch(() => rawRef.current.chips),
      ])
      const next: Raw = { leaderboard, history, colours, chips }
      const parsed = tryParse(next)
      if (!parsed) throw new Error('Sheet changed shape and could not be read')

      const changed =
        next.leaderboard !== rawRef.current.leaderboard ||
        next.history !== rawRef.current.history ||
        next.colours !== rawRef.current.colours ||
        next.chips !== rawRef.current.chips
      setSource('live')
      setError(null)
      setLastChecked(new Date())
      // Scores are typed in player by player. Until everyone has one, a half-filled race would shoot the
      // first player to the top, so keep showing the last complete data and say what we're waiting for.
      if (parsed.pending) {
        setWaiting({ race: parsed.pending.race, scored: parsed.pending.of - parsed.pending.missing.length, of: parsed.pending.of })
        return
      }
      setWaiting(null)
      if (changed) {
        rawRef.current = next
        writeCache(season.id, next)
        setData(parsed)
        setLastUpdated(new Date())
        setJustUpdated(true)
        window.setTimeout(() => setJustUpdated(false), 6000)
      }
    } catch (e) {
      setLastChecked(new Date())
      setSource((s) => (s === 'live' ? 'offline' : s === 'snapshot' || s === 'cached' ? s : 'offline'))
      setError(e instanceof Error ? e.message : 'Could not reach the sheet')
    } finally {
      inFlight.current = false
      setChecking(false)
    }
  }, [season.id])

  useEffect(() => {
    if (season.archived) return // frozen: the bundled copy is the whole story
    void check(true)
    const timer = window.setInterval(() => void check(), POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [check, season.archived])

  const refresh = useCallback(() => void check(true), [check])

  return { data, error, source, checking, lastChecked, lastUpdated, justUpdated, waiting, refresh }
}
