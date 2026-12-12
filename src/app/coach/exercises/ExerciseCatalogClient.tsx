'use client'
// src/app/coach/exercises/ExerciseCatalogClient.tsx
// Katalog ćwiczeń — wyszukiwarka, dodawanie, edycja i usuwanie ćwiczeń z linkami i tagami.
// Ćwiczenie dodane do treningu/planu pod tą samą nazwą dostaje link automatycznie.
// Tagi (kategorie): istniejący tag przypisuje się sam, gdy nazwa ćwiczenia zawiera
// jego słowo (np. „Box Squat” → „squat”).
import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ExternalLink, Pencil, Plus, Search, Trash2, Check, X, Tag } from 'lucide-react'
import { createClient } from '@/utils/supabase/client'
import { SetPageMeta } from '@/components/coach/PageMetaContext'
import { Button, Card, Field } from '@/components/coach/ui'

type Item = { id: number; name: string; link_url: string | null; tags: string[]; trainingUses: number; planUses: number }

function normalizeUrl(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`
}
function cleanName(s: string) { return s.trim().replace(/\s+/g, ' ') }
function fold(s: string) {
  return s.toLocaleLowerCase('pl').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l')
}
function sortPl(list: Item[]) { return [...list].sort((a, b) => a.name.localeCompare(b.name, 'pl', { sensitivity: 'base' })) }
function linkLabel(url: string) {
  try { const u = new URL(url); return u.hostname.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname : '') } catch { return url }
}

// ── Tagi ──────────────────────────────────────────────────────────────
function cleanTag(s: string) { return s.trim().replace(/^#/, '').replace(/\s+/g, ' ').toLocaleLowerCase('pl') }
function words(s: string) { return ' ' + fold(s).replace(/[^a-z0-9]+/g, ' ').trim() }
/** Czy nazwa ćwiczenia zawiera słowo tagu (od początku słowa: „squat” ⊂ „Box Squats”, ale „hop” ⊄ „shop”). */
function nameMatchesTag(name: string, tag: string) {
  const t = words(tag)
  return t.length > 1 && words(name).includes(t)
}
function detectTags(name: string, allTags: string[]) {
  return name.trim() ? allTags.filter(t => nameMatchesTag(name, t)) : []
}
function uniq(list: string[]) { return Array.from(new Set(list)) }
/** Tagi szkicu: ręcznie dodane + wykryte z nazwy, bez tych, które użytkownik usunął. */
function draftTags(name: string, manual: string[], removed: string[], allTags: string[]) {
  return uniq([...manual, ...detectTags(name, allTags)]).filter(t => !removed.includes(t))
}
function tagColors(tag: string) {
  let h = 0
  for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) % 360
  return { background: `hsl(${h} 70% 93%)`, color: `hsl(${h} 45% 30%)`, borderColor: `hsl(${h} 50% 80%)` }
}

function TagChip({ tag, label, onRemove, onClick, active, auto }: {
  tag: string; label?: string; onRemove?: () => void; onClick?: () => void; active?: boolean; auto?: boolean
}) {
  const c = tagColors(tag)
  return (
    <span
      onClick={onClick}
      title={auto ? 'Przypisany automatycznie na podstawie nazwy' : undefined}
      style={{
        ...c, borderWidth: 1, borderStyle: auto ? 'dashed' : 'solid',
        display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 8px', borderRadius: 999,
        fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', cursor: onClick ? 'pointer' : 'default',
        ...(active ? { outline: `2px solid ${c.color}`, outlineOffset: 1 } : null),
      }}>
      {label ?? tag}
      {onRemove && (
        <button type="button" onClick={e => { e.stopPropagation(); onRemove() }} title="Usuń tag"
          style={{ border: 'none', background: 'none', padding: 0, margin: 0, color: 'inherit', display: 'inline-flex', cursor: 'pointer', opacity: 0.7 }}>
          <X size={12} />
        </button>
      )}
    </span>
  )
}

/** Pole z tagami: chipy + wpisywanie nowego tagu (Enter / przecinek). */
function TagInput({ tags, autoTags, onAdd, onRemove, compact }: {
  tags: string[]; autoTags: string[]
  onAdd: (t: string) => void; onRemove: (t: string) => void; compact?: boolean
}) {
  const [text, setText] = useState('')
  function commit() {
    const t = cleanTag(text)
    if (t) onAdd(t)
    setText('')
  }
  return (
    <div style={{
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, minHeight: compact ? 32 : 40, boxSizing: 'border-box',
      padding: compact ? '3px 6px' : '4px 8px', border: '1px solid var(--border)', borderRadius: 8, background: compact ? '#fff' : 'var(--bg)',
    }}>
      {tags.map(t => <TagChip key={t} tag={t} auto={autoTags.includes(t)} onRemove={() => onRemove(t)} />)}
      <input
        list="exercise-catalog-tags"
        value={text}
        onChange={e => {
          const v = e.target.value
          if (v.endsWith(',')) { const t = cleanTag(v.slice(0, -1)); if (t) onAdd(t); setText('') } else setText(v)
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit() }
          if (e.key === 'Backspace' && !text && tags.length) onRemove(tags[tags.length - 1])
        }}
        onBlur={commit}
        placeholder={tags.length ? '' : 'np. squat, mobilność…'}
        style={{ flex: '1 1 80px', minWidth: 80, width: 'auto', border: 'none', outline: 'none', background: 'transparent', padding: '4px 2px', fontSize: 13 }}
      />
    </div>
  )
}

const inputStyle: React.CSSProperties = { width: '100%' }

export default function ExerciseCatalogClient({ initialItems, missingTable, missingTags }: { initialItems: Item[]; missingTable: boolean; missingTags?: boolean }) {
  const router = useRouter()
  const supabase = createClient()
  const [items, setItems] = useState<Item[]>(() => sortPl(initialItems))
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [newLink, setNewLink] = useState('')
  const [newManual, setNewManual] = useState<string[]>([])
  const [newRemoved, setNewRemoved] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(
    missingTable ? 'Aby korzystać z katalogu ćwiczeń, uruchom migrację 202611060001 w Supabase.'
    : missingTags ? 'Aby korzystać z tagów, uruchom migrację 202612120001 w Supabase.' : '')
  const [editId, setEditId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [editLink, setEditLink] = useState('')
  const [editManual, setEditManual] = useState<string[]>([])
  const [editRemoved, setEditRemoved] = useState<string[]>([])

  const tagCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const it of items) for (const t of it.tags) m.set(t, (m.get(t) || 0) + 1)
    return m
  }, [items])
  const allTags = useMemo(() => Array.from(tagCounts.keys()).sort((a, b) => a.localeCompare(b, 'pl')), [tagCounts])

  const newTags = draftTags(newName, newManual, newRemoved, allTags)
  const newAuto = detectTags(newName, allTags).filter(t => !newManual.includes(t))
  const editTags = editId != null ? draftTags(editName, editManual, editRemoved, allTags) : []
  const editAuto = editId != null ? detectTags(editName, allTags).filter(t => !editManual.includes(t)) : []

  const filtered = useMemo(() => {
    const q = fold(query.trim())
    return items.filter(it =>
      (!tagFilter || it.tags.includes(tagFilter)) &&
      (!q || fold(it.name).includes(q) || (it.link_url && fold(it.link_url).includes(q)) || it.tags.some(t => fold(t).includes(q))))
  }, [items, query, tagFilter])

  function isDuplicate(name: string, exceptId?: number) {
    const k = fold(name)
    return items.some(it => it.id !== exceptId && fold(it.name) === k)
  }

  function explain(msg: string) {
    if (/duplicate key|unique/i.test(msg)) return 'Takie ćwiczenie już jest w katalogu.'
    if (/tags/.test(msg)) return 'Aby korzystać z tagów, uruchom migrację 202612120001 w Supabase.'
    if (/exercise_catalog/.test(msg)) return 'Aby korzystać z katalogu ćwiczeń, uruchom migrację 202611060001 w Supabase.'
    return msg
  }

  /**
   * Po utworzeniu nowego tagu proponuje dopisanie go do istniejących ćwiczeń,
   * których nazwa pasuje (np. nowy tag „squat” → „Box Squat”, „BB Split Squat HIMA”).
   */
  async function offerRetroTagging(created: string[], list: Item[], exceptId: number) {
    for (const tag of created) {
      const matches = list.filter(it => it.id !== exceptId && !it.tags.includes(tag) && nameMatchesTag(it.name, tag))
      if (!matches.length) continue
      const preview = matches.slice(0, 8).map(m => `• ${m.name}`).join('\n') + (matches.length > 8 ? `\n… i ${matches.length - 8} więcej` : '')
      if (!confirm(`Nowy tag „${tag}” pasuje do ${matches.length} istniejących ćwiczeń:\n\n${preview}\n\nDodać im ten tag?`)) continue
      const results = await Promise.all(matches.map(m =>
        supabase.from('exercise_catalog').update({ tags: [...m.tags, tag] }).eq('id', m.id).then(r => ({ id: m.id, ok: !r.error }))))
      const okIds = new Set(results.filter(r => r.ok).map(r => r.id))
      setItems(prev => prev.map(x => okIds.has(x.id) && !x.tags.includes(tag) ? { ...x, tags: [...x.tags, tag] } : x))
      if (okIds.size < matches.length) setError('Nie udało się dodać tagu do części ćwiczeń.')
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    const name = cleanName(newName)
    if (!name) return
    if (isDuplicate(name)) { setError(`„${name}” już jest w katalogu.`); return }
    setSaving(true)
    setError('')
    const tags = newTags
    const row: Record<string, unknown> = { name, link_url: normalizeUrl(newLink) }
    if (!missingTags) row.tags = tags
    const { data, error: err } = await supabase
      .from('exercise_catalog')
      .insert(row)
      .select('id, name, link_url')
      .single()
    setSaving(false)
    if (err || !data) { setError(explain(err?.message || 'Nie udało się dodać ćwiczenia.')); return }
    const added: Item = { ...(data as any), tags: missingTags ? [] : tags, trainingUses: 0, planUses: 0 }
    setItems(prev => sortPl([...prev, added]))
    setNewName('')
    setNewLink('')
    setNewManual([])
    setNewRemoved([])
    router.refresh() // przelicz liczbę użyć dla nowej nazwy
    if (!missingTags) await offerRetroTagging(tags.filter(t => !allTags.includes(t)), items, added.id)
  }

  function startEdit(it: Item) {
    setEditId(it.id)
    setEditName(it.name)
    setEditLink(it.link_url || '')
    setEditManual(it.tags)
    setEditRemoved([])
  }

  async function saveEdit(it: Item) {
    const name = cleanName(editName)
    if (!name) return
    if (isDuplicate(name, it.id)) { setError(`„${name}” już jest w katalogu.`); return }
    const link_url = normalizeUrl(editLink)
    const tags = draftTags(name, editManual, editRemoved, allTags)
    setError('')
    const patch: Record<string, unknown> = { name, link_url }
    if (!missingTags) patch.tags = tags
    const { error: err } = await supabase.from('exercise_catalog').update(patch).eq('id', it.id)
    if (err) { setError(explain(err.message)); return }
    setItems(prev => sortPl(prev.map(x => x.id === it.id ? { ...x, name, link_url, tags: missingTags ? x.tags : tags } : x)))
    setEditId(null)
    if (name !== it.name) router.refresh()
    if (!missingTags) await offerRetroTagging(tags.filter(t => !allTags.includes(t)), items, it.id)
  }

  async function handleDelete(it: Item) {
    if (!confirm(`Usunąć „${it.name}” z katalogu? Ćwiczenia w treningach i planach zostaną bez zmian.`)) return
    const { error: err } = await supabase.from('exercise_catalog').delete().eq('id', it.id)
    if (err) { setError(explain(err.message)); return }
    setItems(prev => prev.filter(x => x.id !== it.id))
  }

  async function deleteTagEverywhere(tag: string) {
    const affected = items.filter(it => it.tags.includes(tag))
    if (!confirm(`Usunąć tag „${tag}” ze wszystkich ćwiczeń (${affected.length})? Same ćwiczenia zostaną.`)) return
    const results = await Promise.all(affected.map(m =>
      supabase.from('exercise_catalog').update({ tags: m.tags.filter(t => t !== tag) }).eq('id', m.id).then(r => ({ id: m.id, ok: !r.error }))))
    const okIds = new Set(results.filter(r => r.ok).map(r => r.id))
    setItems(prev => prev.map(x => okIds.has(x.id) ? { ...x, tags: x.tags.filter(t => t !== tag) } : x))
    if (okIds.size < affected.length) setError('Nie udało się usunąć tagu z części ćwiczeń.')
    setTagFilter(null)
  }

  function toggleFilter(t: string) { setTagFilter(f => f === t ? null : t) }

  return (
    <>
      <SetPageMeta title="Katalog ćwiczeń" />
      <datalist id="exercise-catalog-tags">
        {allTags.map(t => <option key={t} value={t} />)}
      </datalist>
      <div className="coach-content">
        <Card style={{ padding: 16 }}>
          <form onSubmit={handleAdd} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, alignItems: 'end' }}>
            <Field label="Nazwa ćwiczenia">
              <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="np. Bulgarian split squat" style={inputStyle} />
            </Field>
            <Field label="Link do filmiku">
              <input value={newLink} onChange={e => setNewLink(e.target.value)} placeholder="https://youtube.com/..." style={inputStyle} />
            </Field>
            {!missingTags && (
              <Field label="Tagi">
                <TagInput
                  tags={newTags} autoTags={newAuto}
                  onAdd={t => { setNewManual(m => uniq([...m, t])); setNewRemoved(r => r.filter(x => x !== t)) }}
                  onRemove={t => { setNewManual(m => m.filter(x => x !== t)); setNewRemoved(r => uniq([...r, t])) }}
                />
              </Field>
            )}
            <div>
              <Button type="submit" variant="gold" disabled={saving || !cleanName(newName)} style={{ width: '100%', justifyContent: 'center', height: 40 }}>
                <Plus size={14} /> Dodaj do katalogu
              </Button>
            </div>
          </form>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10, lineHeight: 1.5 }}>
            Gdy dodasz do treningu lub planu ćwiczenie o tej samej nazwie, link do filmiku doda się automatycznie.
            {!missingTags && <> Tag zatwierdzasz Enterem lub przecinkiem. Istniejące tagi przypisują się same, gdy nazwa zawiera ich słowo (np. „Box Squat” → <b>squat</b>) — takie tagi mają przerywaną ramkę.</>}
          </div>
        </Card>

        {error && (
          <div style={{ margin: '12px 0', padding: '10px 12px', borderRadius: 10, background: '#fdecec', color: '#a12b2b', fontSize: 13, fontWeight: 600 }}>
            {error}
          </div>
        )}

        <div style={{ position: 'relative', margin: '14px 0 10px' }}>
          <Search size={15} style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted-light)' }} />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Szukaj ćwiczenia lub tagu…"
            style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px 10px 36px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)', fontSize: 14, outline: 'none' }}
          />
        </div>

        {allTags.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, margin: '0 0 12px' }}>
            <Tag size={14} style={{ color: 'var(--muted)' }} />
            <button type="button" onClick={() => setTagFilter(null)}
              style={{ border: '1px solid var(--border)', background: tagFilter ? 'var(--card)' : 'var(--ink)', color: tagFilter ? 'var(--muted)' : '#fff', borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
              Wszystkie
            </button>
            {allTags.map(t => (
              <TagChip key={t} tag={t} label={`${t} · ${tagCounts.get(t)}`} active={tagFilter === t} onClick={() => toggleFilter(t)} />
            ))}
            {tagFilter && (
              <button type="button" onClick={() => deleteTagEverywhere(tagFilter)}
                style={{ border: 'none', background: 'none', color: '#a12b2b', fontSize: 12, fontWeight: 600, cursor: 'pointer', marginLeft: 4 }}>
                Usuń tag „{tagFilter}” ze wszystkich
              </button>
            )}
          </div>
        )}

        <Card style={{ padding: '8px 16px' }}>
          {filtered.length === 0 ? (
            <div className="coach-empty-list">{items.length === 0 ? 'Katalog jest pusty — dodaj pierwsze ćwiczenie powyżej.' : 'Brak ćwiczeń pasujących do wyszukiwania.'}</div>
          ) : (
            <div>
              <div style={{ display: 'flex', gap: 10, padding: '4px 4px 8px', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid var(--border)' }}>
                <span style={{ flex: '1 1 30%' }}>Ćwiczenie</span>
                {!missingTags && <span style={{ flex: '1 1 30%' }}>Tagi</span>}
                <span style={{ flex: '1 1 25%' }}>Filmik</span>
                <span style={{ width: 70, textAlign: 'center' }}>Użycia</span>
                <span style={{ width: 64 }} />
              </div>
              {filtered.map(it => {
                const total = it.trainingUses + it.planUses
                const editing = editId === it.id
                return (
                  <div key={it.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '9px 4px', borderBottom: '1px solid var(--border)' }}>
                    {editing ? (
                      <>
                        <input autoFocus value={editName} onChange={e => setEditName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveEdit(it); if (e.key === 'Escape') setEditId(null) }}
                          style={{ flex: '1 1 30%', minWidth: 140, padding: '6px 8px', borderRadius: 8, border: '1.5px solid var(--gold)', fontSize: 13 }} />
                        {!missingTags && (
                          <div style={{ flex: '1 1 30%', minWidth: 140 }}>
                            <TagInput compact
                              tags={editTags} autoTags={editAuto}
                              onAdd={t => { setEditManual(m => uniq([...m, t])); setEditRemoved(r => r.filter(x => x !== t)) }}
                              onRemove={t => { setEditManual(m => m.filter(x => x !== t)); setEditRemoved(r => uniq([...r, t])) }}
                            />
                          </div>
                        )}
                        <input value={editLink} onChange={e => setEditLink(e.target.value)} placeholder="link do filmiku" onKeyDown={e => { if (e.key === 'Enter') saveEdit(it); if (e.key === 'Escape') setEditId(null) }}
                          style={{ flex: '1 1 25%', minWidth: 140, padding: '6px 8px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13 }} />
                      </>
                    ) : (
                      <>
                        <span style={{ flex: '1 1 30%', minWidth: 140, fontWeight: 700, fontSize: 14, color: 'var(--ink)' }}>{it.name}</span>
                        {!missingTags && (
                          <span style={{ flex: '1 1 30%', minWidth: 140, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {it.tags.length
                              ? it.tags.map(t => <TagChip key={t} tag={t} active={tagFilter === t} onClick={() => toggleFilter(t)} />)
                              : <span style={{ color: 'var(--muted-light)', fontSize: 13 }}>—</span>}
                          </span>
                        )}
                        <span style={{ flex: '1 1 25%', minWidth: 140, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {it.link_url ? (
                            <a href={it.link_url} target="_blank" rel="noopener noreferrer" title={it.link_url}
                              style={{ color: '#2c5aa3', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: '100%' }}>
                              <ExternalLink size={13} style={{ flexShrink: 0 }} />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{linkLabel(it.link_url)}</span>
                            </a>
                          ) : <span style={{ color: 'var(--muted-light)' }}>brak linku</span>}
                        </span>
                      </>
                    )}
                    <span title={`Treningi grup: ${it.trainingUses} · Plany: ${it.planUses}`}
                      style={{ width: 70, textAlign: 'center', fontWeight: 800, fontSize: 14, color: total ? 'var(--ink)' : 'var(--muted-light)' }}>
                      {total}×
                    </span>
                    <span style={{ width: 64, display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                      {editing ? (
                        <>
                          <button onClick={() => saveEdit(it)} title="Zapisz" style={iconBtn}><Check size={15} /></button>
                          <button onClick={() => setEditId(null)} title="Anuluj" style={iconBtn}><X size={15} /></button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => startEdit(it)} title="Edytuj" style={iconBtn}><Pencil size={14} /></button>
                          <button onClick={() => handleDelete(it)} title="Usuń z katalogu" style={iconBtn}><Trash2 size={14} /></button>
                        </>
                      )}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </Card>

        <div className="coach-empty-list" style={{ textAlign: 'left', padding: '12px 2px 0' }}>
          {items.length} ćwiczeń w katalogu{tagFilter ? ` (pokazano ${filtered.length} z tagiem „${tagFilter}”)` : ''}. Liczba użyć obejmuje treningi grup i plany (najedź, by zobaczyć podział).
        </div>
      </div>
    </>
  )
}

const iconBtn: React.CSSProperties = {
  border: 'none', background: 'none', color: 'var(--muted)', padding: 4, borderRadius: 6, display: 'inline-flex', cursor: 'pointer',
}
