'use client'
// src/app/coach/plans/[id]/PlanEditorClient.tsx

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/utils/supabase/client'
import { ClipboardList, X, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import PlanTableView, { type ExercisePatch } from './PlanTableView'
import PlanWellnessConfig from '@/components/PlanWellnessConfig'
import { SetPageMeta, usePageMeta } from '@/components/coach/PageMetaContext'
import { Modal, Button } from '@/components/coach/ui'
import { useExerciseCatalog, linkAfterRename, ExerciseCatalogDatalist, EXERCISE_CATALOG_LIST_ID } from '@/lib/exerciseCatalog'
import { insertExercisesWithVariants, copyExerciseOverrides, sortWithVariants, variantLabels } from '@/lib/exerciseVariants'
import { moveExercise, moveBlock } from '@/lib/planReorder'
import { DEFAULT_LEGEND, resolveLegend, sameAsDefault, type LegendItem } from '@/lib/planLegend'

type Plan = {
  id: number
  name: string
  // plan grupy samodzielnej — edytor otwierany z jej zakładki Plan
  group_id?: number | null
}

type Week = {
  id: number
  plan_id: number
  week_number: number
  name?: string | null
  // data tygodnia (migracja 202611210001) — tygodnie ustawiają się według niej
  start_date?: string | null
}

type Day = {
  id: number
  week_id: number
  day_name: string
  day_order: number
  coach_intro?: string | null
  coach_outro?: string | null
  coach_closing?: string | null
  // data treningu (migracja 202611120003)
  training_date?: string | null
}

type ExerciseLibraryItem = {
  id: number
  name: string
  category?: string | null
}

type WarmupSet = {
  reps?: string
  weight_kg?: string
  note?: string
}

// Jedna seria główna: własne powt./ciężar/tempo/RIR (zamiast jednej wspólnej
// rozpiski na całe ćwiczenie). Wzorem WarmupSet. Dla ćwiczeń ISO: seconds
// (czas napięcia) i intensity (tylko PIMA) zamiast reps/tempo.
type WorkSet = {
  reps?: string
  weight_kg?: string
  tempo?: string
  rir?: string
  seconds?: string
  intensity?: string
  // ISO: przerwa (w sekundach) między powtórzeniami W OBRĘBIE tej serii
  // (inaczej niż przerwa między samymi seriami, którą trenerka planuje sama).
  rest?: string
  // ekscentryczne: czas fazy ekscentrycznej (s) i hold w rozciągnięciu (s) — zamiast tempa
  ecc?: string
  hold?: string
}

type BlockExercise = {
  id?: number
  block_id: number
  exercise_id?: number | null
  exercise_code?: string | null
  exercise_order: number
  sets: number
  reps?: string | null
  tempo?: string | null
  weight_kg?: number | null
  rir?: number | null
  is_warmup: boolean
  warmup_sets?: WarmupSet[] | null
  work_sets?: WorkSet[] | null
  iso?: boolean | null
  iso_type?: 'PIMA' | 'HIMA' | null
  // ćwiczenie ekscentryczne (obok standardowego i ISO)
  ecc?: boolean | null
  coach_comment?: string | null
  exercise_url?: string | null
  exercise?: ExerciseLibraryItem | null
  // wariant ćwiczenia (1b, 1c...): id ćwiczenia bazowego (1a) i zawodniczki, które go robią
  variant_of?: number | null
  variant_athlete_ids?: number[] | null
  // ćwiczenie indywidualne — parametry każdej zawodniczki w athlete_exercise_overrides
  is_individual?: boolean | null
}

// Czas zamiast powtórzeń: zapisywany w polu powtórzeń jako np. 30'' — widać go wszędzie tam, gdzie powtórzenia
const TIME_SUFFIX = /\s*(''|"|s|sek)\s*$/i
const isTimeVal = (v?: string | null) => !!v && TIME_SUFFIX.test(v.trim())
const stripTime = (v?: string | null) => (v || '').trim().replace(TIME_SUFFIX, '')
const toTime = (v: string) => { const t = stripTime(v); return t ? `${t}''` : '' }

// Parametry jednej zawodniczki w ćwiczeniu indywidualnym (puste = jak w planie)
type IndivRow = { sets: string; reps: string; weight: string; tempo: string; comment: string }
const EMPTY_INDIV: IndivRow = { sets: '', reps: '', weight: '', tempo: '', comment: '' }

type Block = {
  id: number
  day_id: number
  block_name: string
  block_order: number
  rounds: number
  workout_block_exercises?: BlockExercise[]
}

interface Props {
  plan: Plan
  // zawodniczki planu — do przydziału wariantów ćwiczeń
  athletes?: { id: number; full_name: string }[]
  athletesFromPool?: boolean
  weeks: Week[]
  days: Day[]
  blocks: Block[]
  exercises: ExerciseLibraryItem[]
  allPlans: Plan[]
  allWeeks: Week[]
  allDays: Day[]
  allBlocks: Block[]
}

// Schowek edytora (kopiuj / wklej): cały trening, blok albo ćwiczenia (z wariantami).
// Trzymany też w localStorage — można wkleić w innym planie.
type PlanClipboard =
  | { kind: 'block'; block: Block }
  | { kind: 'exercises'; exercises: BlockExercise[] }
  | { kind: 'day'; day: Day; blocks: Block[] }
const CLIPBOARD_KEY = 'cheer-plan-clipboard'

function formatExerciseName(name: string) {
  return name.replace(/-/g, ' ')
}

function nextBlockName(count: number) {
  return `Blok ${String.fromCharCode(65 + count)}`
}

function normalizeWarmupSets(value?: WarmupSet[] | null): WarmupSet[] {
  if (!Array.isArray(value) || value.length === 0) {
    return [{ reps: '', weight_kg: '', note: '' }]
  }

  return value.map(set => ({
    reps: set.reps?.toString() || '',
    weight_kg: set.weight_kg?.toString() || '',
    note: set.note?.toString() || '',
  }))
}

function cleanWarmupSets(value: WarmupSet[]): WarmupSet[] {
  return value
    .map(set => ({
      reps: set.reps?.trim() || '',
      weight_kg: set.weight_kg?.trim() || '',
      note: set.note?.trim() || '',
    }))
    .filter(set => set.reps || set.weight_kg || set.note)
}

function isWarmupColumnError(error: { message?: string; code?: string } | null) {
  const message = error?.message?.toLowerCase() || ''
  return message.includes('warmup_sets')
}

function exercisePayloadWithoutWarmup<T extends { warmup_sets?: WarmupSet[] }>(payload: T) {
  const rest = { ...payload }
  delete rest.warmup_sets
  return rest
}

// Serie główne: jeśli ćwiczenie ma już zapisane work_sets, użyj ich wprost.
// W przeciwnym razie zbuduj tyle wierszy, ile wynosi dotychczasowa liczba serii,
// wypełnionych dotychczasową (wspólną) rozpiską — nic nie znika przy przejściu
// na edycję per-seria.
function normalizeWorkSets(exercise: BlockExercise): WorkSet[] {
  if (Array.isArray(exercise.work_sets) && exercise.work_sets.length > 0) {
    return exercise.work_sets.map(set => ({
      reps: set.reps?.toString() || '',
      weight_kg: set.weight_kg?.toString() || '',
      tempo: set.tempo?.toString() || '',
      rir: set.rir?.toString() || '',
      seconds: set.seconds?.toString() || '',
      intensity: set.intensity?.toString() || '',
      rest: set.rest?.toString() || '',
      ecc: set.ecc?.toString() || '',
      hold: set.hold?.toString() || '',
    }))
  }
  const count = Math.max(exercise.sets || 1, 1)
  return Array.from({ length: count }, () => ({
    reps: exercise.reps || '',
    weight_kg: exercise.weight_kg?.toString() || '',
    tempo: exercise.tempo || '',
    rir: exercise.rir?.toString() || '',
    seconds: '',
    intensity: '',
    rest: '',
    ecc: '',
    hold: '',
  }))
}

function cleanWorkSets(value: WorkSet[]): WorkSet[] {
  return value.map(set => ({
    reps: set.reps?.trim() || '',
    weight_kg: set.weight_kg?.trim() || '',
    tempo: set.tempo?.trim() || '',
    rir: set.rir?.trim() || '',
    seconds: set.seconds?.trim() || '',
    intensity: set.intensity?.trim() || '',
    rest: set.rest?.trim() || '',
    ecc: set.ecc?.trim() || '',
    hold: set.hold?.trim() || '',
  }))
}

function isWorkSetsColumnError(error: { message?: string; code?: string } | null) {
  const message = error?.message?.toLowerCase() || ''
  return message.includes('work_sets')
}

function exercisePayloadWithoutWorkSets<T extends { work_sets?: WorkSet[] }>(payload: T) {
  const rest = { ...payload }
  delete rest.work_sets
  return rest
}

function isIsoColumnError(error: { message?: string; code?: string } | null) {
  const message = error?.message?.toLowerCase() || ''
  return message.includes("'iso'") || message.includes('iso_type')
}

function isEccColumnError(error: { message?: string; code?: string } | null) {
  return (error?.message?.toLowerCase() || '').includes("'ecc'")
}

function exercisePayloadWithoutEcc<T extends { ecc?: boolean }>(payload: T) {
  const rest = { ...payload }
  delete rest.ecc
  return rest
}

// Skrót serii ekscentrycznej do kolumny tempo — tak widzi go zawodniczka w aplikacji
// (która pokazuje tempo ćwiczenia): "ECC 5''" albo "ECC 5'' · hold 3''"
function eccTempoLabel(set?: { ecc?: string; hold?: string } | null): string | null {
  if (!set?.ecc && !set?.hold) return null
  return [set.ecc ? `ECC ${set.ecc}''` : '', set.hold ? `hold ${set.hold}''` : ''].filter(Boolean).join(' · ')
}

function exercisePayloadWithoutIso<T extends { iso?: boolean; iso_type?: string | null }>(payload: T) {
  const rest = { ...payload }
  delete rest.iso
  delete rest.iso_type
  return rest
}

// Formularz ćwiczenia (w oknie edytora planu) — style .exf-* w coach-theme.css
function ExerciseEditForm({
  exercise,
  exercises,
  athletes,
  linkFor,
  onSave,
  onDelete,
  onClose,
}: {
  exercise: BlockExercise
  exercises: ExerciseLibraryItem[]
  athletes: { id: number; full_name: string }[]
  linkFor: (name: string | null | undefined) => string | null
  onSave: (data: BlockExercise, variants?: BlockExercise[]) => void
  onDelete: () => void
  onClose: () => void
}) {
  // „albo” — przy dodawaniu nowego ćwiczenia można od razu dopisać warianty (1b, 1c…)
  const canAddVariants = !exercise.id && exercise.variant_of == null
  const [variantNames, setVariantNames] = useState<string[]>([])
  // Nazwa ćwiczenia wpisywana z podpowiedziami z katalogu. Starsze ćwiczenia powiązane
  // z dawną biblioteką (exercise_id) zachowują powiązanie, dopóki nazwa się nie zmieni.
  const libraryName = exercise.exercise_id ? (exercise.exercise?.name || exercises.find(x => x.id === exercise.exercise_id)?.name || '') : ''
  const [exerciseCode, setExerciseCode] = useState(exercise.exercise_code || (libraryName ? formatExerciseName(libraryName) : ''))
  const keepLibrary = !!exercise.exercise_id && !!libraryName && exerciseCode.trim() === formatExerciseName(libraryName)
  const [iso, setIso] = useState(exercise.iso || false)
  const [isoType, setIsoType] = useState<'PIMA' | 'HIMA'>(exercise.iso_type || 'PIMA')
  const [ecc, setEcc] = useState(!exercise.iso && !!exercise.ecc)
  // ISO zapisane z czasem w kolumnie powtórzeń (30'') — przenosimy go do „Czas (s)”
  const [workSets, setWorkSets] = useState<WorkSet[]>(() => normalizeWorkSets(exercise).map(w =>
    exercise.iso && !(w.seconds || '').trim() && isTimeVal(w.reps) ? { ...w, seconds: stripTime(w.reps), reps: '' } : w))
  const [comment, setComment] = useState(exercise.coach_comment || '')
  const [isWarmup, setIsWarmup] = useState(exercise.is_warmup || false)
  const [warmupSets, setWarmupSets] = useState<WarmupSet[]>(normalizeWarmupSets(exercise.warmup_sets))
  const [exerciseUrl, setExerciseUrl] = useState(exercise.exercise_url || '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  // powtórzenia albo czas (s) — wykryte z zapisanych serii (30'' = czas)
  const [timeMode, setTimeMode] = useState(() => {
    const filled = normalizeWorkSets(exercise).map(w => w.reps?.trim()).filter(Boolean)
    return !exercise.iso && filled.length > 0 && filled.every(r => isTimeVal(r))
  })
  const [individual, setIndividual] = useState(!!exercise.is_individual)
  const [indiv, setIndiv] = useState<Record<number, IndivRow>>({})
  const [indivLoaded, setIndivLoaded] = useState<Set<number>>(new Set())

  const supabase = createClient()

  // istniejące indywidualne parametry zawodniczek tego ćwiczenia
  useEffect(() => {
    if (!exercise.id) return
    let cancelled = false
    ;(async () => {
      const { data } = await supabase.from('athlete_exercise_overrides')
        .select('athlete_id, sets_override, reps_override, weight_override, tempo_override, coach_note_override')
        .eq('block_exercise_id', exercise.id)
      if (cancelled || !data) return
      const rows: Record<number, IndivRow> = {}
      for (const o of data as { athlete_id: number; sets_override: number | null; reps_override: string | null; weight_override: number | null; tempo_override: string | null; coach_note_override?: string | null }[]) {
        rows[o.athlete_id] = { sets: o.sets_override?.toString() || '', reps: o.reps_override || '', weight: o.weight_override?.toString() || '', tempo: o.tempo_override || '', comment: o.coach_note_override || '' }
      }
      setIndiv(rows)
      setIndivLoaded(new Set(Object.keys(rows).map(Number)))
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exercise.id])

  function updateIndiv(athleteId: number, field: keyof IndivRow, value: string) {
    setIndiv(prev => ({ ...prev, [athleteId]: { ...EMPTY_INDIV, ...prev[athleteId], [field]: value } }))
  }

  // Zmiana typu ćwiczenia. Czas wpisany w kolumnę powtórzeń (np. 30'') przy przejściu na ISO
  // trafia do kolumny „Czas (s)”, a przy powrocie z ISO wraca jako czas serii.
  function selectType(next: 'std' | 'iso' | 'ecc') {
    if (next === 'iso' && !iso) {
      setWorkSets(prev => prev.map(w => {
        const r = w.reps?.trim() || ''
        if (!(w.seconds || '').trim() && r && (timeMode || isTimeVal(r))) return { ...w, seconds: stripTime(r), reps: '' }
        return w
      }))
      setTimeMode(false)
    } else if (next !== 'iso' && iso) {
      const moved = workSets.some(w => (w.seconds || '').trim() && !(w.reps || '').trim())
      if (moved && next === 'std') {
        setWorkSets(prev => prev.map(w => (w.seconds || '').trim() && !(w.reps || '').trim() ? { ...w, reps: toTime(w.seconds || ''), seconds: '', tempo: '' } : w))
        setTimeMode(true)
      }
    }
    setIso(next === 'iso')
    setEcc(next === 'ecc')
  }

  function switchTimeMode(on: boolean) {
    if (on === timeMode) return
    const conv = (v?: string) => (v ? (on ? toTime(v) : stripTime(v)) : v)
    // przy czasie tempo nie ma sensu — czyścimy je
    setWorkSets(prev => prev.map(w => ({ ...w, reps: conv(w.reps), ...(on ? { tempo: '' } : {}) })))
    setIndiv(prev => Object.fromEntries(Object.entries(prev).map(([k, r]) => [k, { ...r, reps: conv(r.reps) || '' }])))
    setTimeMode(on)
  }

  // zapis indywidualnych parametrów (upsert tylko tych pól — reszta zmian zawodniczki zostaje)
  async function saveIndividual(exId: number): Promise<string | null> {
    const rows = athletes.map(a => {
      const r = individual ? (indiv[a.id] || EMPTY_INDIV) : EMPTY_INDIV
      const sets = parseInt(r.sets)
      const weight = parseFloat(r.weight.replace(',', '.'))
      return {
        athlete_id: a.id, block_exercise_id: exId,
        sets_override: isNaN(sets) ? null : sets,
        reps_override: r.reps.trim() || null,
        weight_override: isNaN(weight) ? (/^\s*bw\s*$/i.test(r.weight) ? 0 : null) : weight,
        tempo_override: r.tempo.trim() || null,
        // komentarz tylko dla tej zawodniczki — u niej zastępuje ogólny komentarz ćwiczenia
        coach_note_override: r.comment.trim() || null,
      }
    }).filter(r => indivLoaded.has(r.athlete_id) || r.sets_override != null || r.reps_override || r.weight_override != null || r.tempo_override || r.coach_note_override)
    if (rows.length === 0) return null
    const { error } = await supabase.from('athlete_exercise_overrides').upsert(rows, { onConflict: 'athlete_id,block_exercise_id' })
    return error ? error.message : null
  }
  const isNew = !exercise.id
  const canSave = exerciseCode.trim().length > 0

  const workSetInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  function focusWorkSetCell(rowIndex: number, colIndex: number) {
    workSetInputRefs.current[`${rowIndex}-${colIndex}`]?.focus()
  }
  function handleWorkSetKeyDown(e: React.KeyboardEvent<HTMLInputElement>, rowIndex: number, colIndex: number) {
    const input = e.currentTarget
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusWorkSetCell(rowIndex - 1, colIndex)
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault()
      focusWorkSetCell(rowIndex + 1, colIndex)
    } else if (e.key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0) {
      e.preventDefault()
      focusWorkSetCell(rowIndex, colIndex - 1)
    } else if (e.key === 'ArrowRight' && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) {
      e.preventDefault()
      focusWorkSetCell(rowIndex, colIndex + 1)
    }
  }

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    setSaveError('')
    const cleanSets = cleanWorkSets(workSets)
    const first = cleanSets[0]
    const payload = {
      block_id: exercise.block_id,
      exercise_id: keepLibrary ? exercise.exercise_id! : null,
      exercise_code: keepLibrary ? null : exerciseCode.trim().replace(/\s+/g, ' '),
      exercise_order: exercise.exercise_order,
      iso,
      iso_type: iso ? isoType : null,
      // ecc wysyłamy tylko dla ćwiczeń ekscentrycznych (albo przy zmianie z ekscentrycznego) — bez migracji reszta działa
      ...(ecc || exercise.ecc ? { ecc: !iso && ecc } : {}),
      // Kolumny sets/reps/tempo/weight_kg/rir zostają wypełnione danymi
      // pierwszej serii — tak widoki, które jeszcze nie znają work_sets
      // (np. tabela planu), pokazują sensowny skrót zamiast pustki. Dla ISO
      // reps/tempo nie mają zastosowania (jest czas/intensywność zamiast nich).
      sets: cleanSets.length || 1,
      reps: iso ? null : (first?.reps || null),
      tempo: iso ? null : ecc ? eccTempoLabel(first) : (first?.tempo || null),
      weight_kg: first?.weight_kg ? parseFloat(first.weight_kg) : null,
      rir: first?.rir ? parseInt(first.rir) : null,
      work_sets: cleanSets,
      coach_comment: comment.trim() || null,
      is_warmup: isWarmup,
      warmup_sets: isWarmup ? cleanWarmupSets(warmupSets) : [],
      exercise_url: exerciseUrl.trim() || null,
      // indywidualne — wysyłane tylko, gdy włączone (albo było włączone), żeby reszta działała bez migracji
      ...(individual || exercise.is_individual ? { is_individual: individual } : {}),
      // wariant (1b, 1c...) — wysyłane tylko dla wariantów, żeby zwykłe ćwiczenia działały bez migracji
      ...(exercise.variant_of != null ? { variant_of: exercise.variant_of, variant_athlete_ids: exercise.variant_athlete_ids ?? [] } : {}),
    }

    let result = isNew
      ? await supabase.from('workout_block_exercises').insert(payload).select('*, exercise:exercises(*)')
      : await supabase.from('workout_block_exercises').update(payload).eq('id', exercise.id)
    let data = 'data' in result ? result.data : null
    let error = result.error
    if (isEccColumnError(error)) {
      setSaving(false)
      setSaveError('Aby dodawać ćwiczenia ekscentryczne, uruchom migrację 202610050004.')
      return
    }
    if (isIsoColumnError(error)) {
      const withoutIso = exercisePayloadWithoutEcc(exercisePayloadWithoutIso(payload))
      result = isNew
        ? await supabase.from('workout_block_exercises').insert(withoutIso).select('*, exercise:exercises(*)')
        : await supabase.from('workout_block_exercises').update(withoutIso).eq('id', exercise.id)
      data = 'data' in result ? result.data : null
      error = result.error
    }
    if (isWorkSetsColumnError(error)) {
      const withoutWorkSets = exercisePayloadWithoutWorkSets(exercisePayloadWithoutIso(payload))
      result = isNew
        ? await supabase.from('workout_block_exercises').insert(withoutWorkSets).select('*, exercise:exercises(*)')
        : await supabase.from('workout_block_exercises').update(withoutWorkSets).eq('id', exercise.id)
      data = 'data' in result ? result.data : null
      error = result.error
    }
    if (isWarmupColumnError(error)) {
      const fallbackPayload = exercisePayloadWithoutWarmup(exercisePayloadWithoutWorkSets(exercisePayloadWithoutIso(payload)))
      const fallbackResult = isNew
        ? await supabase.from('workout_block_exercises').insert(fallbackPayload).select('*, exercise:exercises(*)')
        : await supabase.from('workout_block_exercises').update(fallbackPayload).eq('id', exercise.id)
      data = fallbackResult.data
      error = fallbackResult.error
    }
    if (error && /is_individual/.test(error.message || '')) {
      setSaving(false)
      setSaveError('Aby oznaczać ćwiczenia jako indywidualne, uruchom migrację 202611120001 w Supabase.')
      return
    }
    setSaving(false)
    if (error) {
      setSaveError(/variant_of|variant_athlete_ids/.test(error.message || '')
        ? 'Aby dodawać warianty ćwiczeń, uruchom migrację 202610050003.'
        : isIsoColumnError(error)
        ? 'Brakuje pól na ćwiczenia ISO w bazie. Dodaj kolumny iso/iso_type w Supabase.'
        : isWorkSetsColumnError(error)
        ? 'Brakuje pola na serie w bazie. Dodaj kolumnę work_sets w Supabase.'
        : isWarmupColumnError(error)
        ? 'Brakuje pola na serie rozgrzewkowe w bazie. Dodaj kolumne warmup_sets w Supabase.'
        : `Nie udalo sie zapisac: ${error.message}`)
      return
    }
    const returnedExercise = Array.isArray(data) ? data[0] : data
    const fallbackExercise = !isNew
      ? {
          ...exercise,
          ...payload,
          id: exercise.id,
          exercise: keepLibrary ? exercise.exercise || exercises.find(item => item.id === exercise.exercise_id) || null : null,
        }
      : null
    const savedExercise = returnedExercise || fallbackExercise
    if (!savedExercise) {
      setSaveError('Nie udalo sie odswiezyc zapisanego cwiczenia. Sprobuj ponownie.')
      return
    }
    if ((individual || exercise.is_individual) && savedExercise.id) {
      const err = await saveIndividual(savedExercise.id as number)
      if (err) { onSave(savedExercise as BlockExercise); setSaveError(`Ćwiczenie zapisane, ale nie udało się zapisać parametrów zawodniczek: ${err}`); return }
    }
    // warianty „albo” — te same parametry, inna nazwa; przydział zawodniczek wybiera się zaraz po zapisie
    const names = variantNames.map(n => n.trim().replace(/s+/g, ' ')).filter(Boolean)
    if (canAddVariants && names.length && savedExercise.id) {
      const { exercise_id: _id, is_individual: _ind, ...base } = payload as typeof payload & { is_individual?: boolean }
      const rows = names.map(name => ({
        ...base,
        exercise_id: null,
        exercise_code: name,
        exercise_url: linkFor(name),
        variant_of: savedExercise.id as number,
        variant_athlete_ids: [] as number[],
      }))
      const { data: vData, error: vErr } = await supabase.from('workout_block_exercises').insert(rows).select('*, exercise:exercises(*)')
      if (vErr) {
        onSave(savedExercise as BlockExercise)
        setSaveError(/variant_of|variant_athlete_ids/.test(vErr.message || '')
          ? 'Ćwiczenie zapisane. Aby dodawać warianty, uruchom migrację 202610050003.'
          : `Ćwiczenie zapisane, ale nie udało się dodać wariantu: ${vErr.message}`)
        return
      }
      onSave(savedExercise as BlockExercise, (vData || []) as BlockExercise[])
      onClose()
      return
    }
    onSave(savedExercise as BlockExercise)
    onClose()
  }

  async function handleDelete() {
    if (!exercise.id) {
      onClose()
      return
    }
    setSaving(true)
    await supabase.from('workout_block_exercises').delete().eq('id', exercise.id)
    setSaving(false)
    onDelete()
    onClose()
  }

  function updateWarmupSet(index: number, field: keyof WarmupSet, value: string) {
    setWarmupSets(prev => prev.map((set, setIndex) => setIndex === index ? { ...set, [field]: value } : set))
  }

  function addWarmupSet() {
    setWarmupSets(prev => [...prev, { reps: '', weight_kg: '', note: '' }])
  }

  function removeWarmupSet(index: number) {
    setWarmupSets(prev => prev.length === 1 ? [{ reps: '', weight_kg: '', note: '' }] : prev.filter((_, setIndex) => setIndex !== index))
  }

  function updateWorkSet(index: number, field: keyof WorkSet, value: string) {
    setWorkSets(prev => {
      // Wpis w 1. serii przepisuje się do pozostałych, jeśli są puste albo miały to samo co 1. seria
      // (czyli nie były zmieniane osobno) — inne, ręcznie wpisane wartości zostają.
      const prevFirst = prev[0]?.[field] || ''
      return prev.map((set, setIndex) => {
        if (setIndex === index) return { ...set, [field]: value }
        if (index === 0 && (!(set[field] || '') || (set[field] || '') === prevFirst)) return { ...set, [field]: value }
        return set
      })
    })
  }

  function addWorkSet() {
    setWorkSets(prev => {
      const last = prev[prev.length - 1]
      // nowa seria dziedziczy wartości z poprzedniej — szybciej się wpisuje
      return [...prev, last ? { ...last } : { reps: '', weight_kg: '', tempo: '', rir: '', seconds: '', intensity: '', rest: '', ecc: '', hold: '' }]
    })
  }

  function removeWorkSet(index: number) {
    setWorkSets(prev => prev.length === 1 ? prev : prev.filter((_, setIndex) => setIndex !== index))
  }

  const typeHint = ecc
    ? 'Każda seria może mieć inne powtórzenia, ciężar, czas fazy ekscentrycznej, hold w rozciągnięciu i RIR.'
    : iso
      ? 'Każda seria może mieć inny czas napięcia, liczbę powtórzeń, przerwę (rest) między nimi, ciężar i RIR.'
      : timeMode
        ? 'Każda seria może mieć inny czas, ciężar i RIR.'
        : 'Każda seria może mieć inne powtórzenia, ciężar, tempo i RIR.'
  const allCols = ecc
    ? [{ field: 'reps' as const, label: 'Powt.', placeholder: '5' }, { field: 'weight_kg' as const, label: 'Ciężar', placeholder: 'kg' }, { field: 'ecc' as const, label: 'Ekscentryka (s)', placeholder: '5' }, { field: 'hold' as const, label: 'Hold (s)', placeholder: '-' }, { field: 'rir' as const, label: 'RIR', placeholder: '-' }]
    : iso
    ? (isoType === 'PIMA'
      ? [{ field: 'seconds' as const, label: 'Czas (s)', placeholder: '20' }, { field: 'reps' as const, label: 'Powt.', placeholder: '-' }, { field: 'rest' as const, label: 'Rest (s)', placeholder: '-' }, { field: 'weight_kg' as const, label: 'Ciężar', placeholder: 'kg' }, { field: 'intensity' as const, label: 'Intens. (%)', placeholder: '%' }, { field: 'rir' as const, label: 'RIR', placeholder: '-' }]
      : [{ field: 'seconds' as const, label: 'Czas (s)', placeholder: '20' }, { field: 'reps' as const, label: 'Powt.', placeholder: '-' }, { field: 'rest' as const, label: 'Rest (s)', placeholder: '-' }, { field: 'weight_kg' as const, label: 'Ciężar', placeholder: 'kg' }, { field: 'rir' as const, label: 'RIR', placeholder: '-' }])
    : [{ field: 'reps' as const, label: 'Powt.', placeholder: '8-10' }, { field: 'weight_kg' as const, label: 'Ciężar', placeholder: 'kg' }, { field: 'tempo' as const, label: 'Tempo', placeholder: '3-1-2-0' }, { field: 'rir' as const, label: 'RIR', placeholder: '-' }]
  const timeCols = !iso && timeMode
  // seria na czas — kolumna tempo niepotrzebna
  const cols = timeCols ? allCols.filter(c => c.field !== 'tempo') : allCols
  const colLabel = (c: { field: string; label: string }) => (timeCols && c.field === 'reps' ? 'Czas (s)' : c.label)

  return (
    <div className="exf">
      {/* nazwa — podpowiedzi z katalogu ćwiczeń (link do filmiku dodaje się sam) */}
      <section className="exf-sec">
        <div className="exf-head">
          <span className="exf-label">Ćwiczenie</span>
        </div>
        <input className="exf-input exf-input-lg" list={EXERCISE_CATALOG_LIST_ID} value={exerciseCode} autoFocus={isNew} onChange={e => {
          const l = linkAfterRename(linkFor, exerciseCode, e.target.value, exerciseUrl.trim() || null)
          if (l !== undefined) setExerciseUrl(l || '')
          setExerciseCode(e.target.value)
        }} placeholder="Zacznij pisać — podpowiedzi z katalogu ćwiczeń" />
        {canAddVariants && variantNames.map((v, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#7c3aed', textTransform: 'uppercase', letterSpacing: '.04em', minWidth: 34 }}>albo</span>
            <input className="exf-input" list={EXERCISE_CATALOG_LIST_ID} value={v} autoFocus
              onChange={e => setVariantNames(prev => prev.map((x, j) => j === i ? e.target.value : x))}
              placeholder={`Wariant ${String.fromCharCode(98 + i)} — np. lżejsza wersja ćwiczenia`} style={{ flex: 1 }} />
            <button type="button" className="exf-x" title="Usuń wariant" onClick={() => setVariantNames(prev => prev.filter((_, j) => j !== i))}
              style={{ border: 'none', background: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 4 }}>×</button>
          </div>
        ))}
        {canAddVariants && (
          <button type="button" className="exf-add" onClick={() => setVariantNames(prev => [...prev, ''])}>
            + Dodaj wariant (zawodniczki robią to <b>albo</b> inne ćwiczenie)
          </button>
        )}
        {canAddVariants && variantNames.length > 0 && (
          <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 6 }}>
            Warianty dostaną te same serie i parametry. Po zapisie wybierzesz, która zawodniczka robi który wariant.
          </div>
        )}
      </section>

      {/* typ ćwiczenia (+ wariant ISO w tym samym wierszu) */}
      <section className="exf-sec">
        <div className="exf-type-row">
          <div>
            <span className="exf-label">Typ</span>
            <div className="exf-seg">
              <button type="button" className={!iso && !ecc ? 'on' : ''} onClick={() => selectType('std')}>Standardowe</button>
              <button type="button" className={iso ? 'on' : ''} onClick={() => selectType('iso')}>Izometryczne (ISO)</button>
              <button type="button" className={ecc ? 'on' : ''} onClick={() => selectType('ecc')}>Ekscentryczne</button>
            </div>
          </div>
          {iso && (
            <div>
              <span className="exf-label">Wariant ISO</span>
              <div className="exf-seg exf-seg-gold">
                {(['PIMA', 'HIMA'] as const).map(v => (
                  <button key={v} type="button" className={isoType === v ? 'on' : ''} onClick={() => setIsoType(v)}>{v}</button>
                ))}
              </div>
            </div>
          )}
        </div>
        {iso && (
          <div className="exf-hint" style={{ marginTop: 6 }}>
            {isoType === 'PIMA'
              ? 'PIMA — napięcie z narastającą intensywnością (%). Podaj docelową intensywność.'
              : 'HIMA — napięcie na stałej, maksymalnej intensywności przez cały czas trwania.'}
          </div>
        )}
      </section>

      {/* serie główne */}
      <section className="exf-card">
        <div className="exf-card-head">
          <span className="exf-card-title">Serie <span className="exf-count">{workSets.length}</span></span>
          <span className="exf-hint">{typeHint}</span>
          {!iso && (
            <div className="exf-seg exf-seg-sm" style={{ marginLeft: 'auto' }} title="Powtórzenia albo czas trwania serii (zapisywany jako np. 30'')">
              <button type="button" className={!timeMode ? 'on' : ''} onClick={() => switchTimeMode(false)}>Powtórzenia</button>
              <button type="button" className={timeMode ? 'on' : ''} onClick={() => switchTimeMode(true)}>Czas</button>
            </div>
          )}
        </div>
        <div className="exf-table-wrap">
          <table className="exf-sets">
            <thead>
              <tr>
                <th style={{ width: 28 }} />
                {cols.map(c => <th key={c.field}>{colLabel(c)}</th>)}
                <th style={{ width: 28 }} />
              </tr>
            </thead>
            <tbody>
              {workSets.map((set, index) => (
                <tr key={index}>
                  <td><span className="exf-num">{index + 1}</span></td>
                  {cols.map((c, colIndex) => (
                    <td key={c.field}>
                      <input
                        ref={el => { workSetInputRefs.current[`${index}-${colIndex}`] = el }}
                        value={timeCols && c.field === 'reps' ? stripTime(set.reps) : (set[c.field] || '')}
                        onChange={e => updateWorkSet(index, c.field, timeCols && c.field === 'reps' ? toTime(e.target.value) : e.target.value)}
                        onKeyDown={e => handleWorkSetKeyDown(e, index, colIndex)}
                        placeholder={timeCols && c.field === 'reps' ? '30' : c.placeholder}
                      />
                    </td>
                  ))}
                  <td>
                    <button type="button" className="exf-x" onClick={() => removeWorkSet(index)} disabled={workSets.length === 1} title="Usuń serię"><X size={13} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" className="exf-add" onClick={addWorkSet}>+ Dodaj serię</button>
      </section>

      {/* serie rozgrzewkowe */}
      <section className="exf-card">
        <label className="exf-toggle">
          <input type="checkbox" checked={isWarmup} onChange={e => setIsWarmup(e.target.checked)} />
          <span className="exf-switch" />
          <span className="exf-card-title">Serie rozgrzewkowe{isWarmup && <span className="exf-count">{warmupSets.length}</span>}</span>
          <span className="exf-hint">{isWarmup ? 'Każda seria może mieć inną liczbę powtórzeń i ciężar.' : 'wyłączone'}</span>
        </label>
        {isWarmup && (
          <>
            <div className="exf-table-wrap" style={{ marginTop: 8 }}>
              <table className="exf-sets">
                <thead>
                  <tr>
                    <th style={{ width: 28 }} />
                    <th>Powt.</th>
                    <th>Ciężar</th>
                    <th style={{ width: '40%' }}>Komentarz</th>
                    <th style={{ width: 28 }} />
                  </tr>
                </thead>
                <tbody>
                  {warmupSets.map((set, index) => (
                    <tr key={index}>
                      <td><span className="exf-num exf-num-warm">R{index + 1}</span></td>
                      <td><input value={set.reps || ''} onChange={e => updateWarmupSet(index, 'reps', e.target.value)} placeholder="powt." /></td>
                      <td><input value={set.weight_kg || ''} onChange={e => updateWarmupSet(index, 'weight_kg', e.target.value)} placeholder="kg" /></td>
                      <td><input value={set.note || ''} onChange={e => updateWarmupSet(index, 'note', e.target.value)} placeholder="komentarz" style={{ textAlign: 'left' }} /></td>
                      <td><button type="button" className="exf-x" onClick={() => removeWarmupSet(index)} title="Usuń serię"><X size={13} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className="exf-add" onClick={addWarmupSet}>+ Dodaj serię rozgrzewkową</button>
          </>
        )}
      </section>

      {/* ćwiczenie indywidualne: parametry każdej zawodniczki */}
      <section className="exf-card">
        <label className="exf-toggle">
          <input type="checkbox" checked={individual} onChange={e => setIndividual(e.target.checked)} />
          <span className="exf-switch" />
          <span className="exf-card-title">Indywidualne parametry</span>
          <span className="exf-hint">{individual ? 'Każda zawodniczka ma własne serie / powtórzenia / ciężar — puste pole = jak w seriach powyżej.' : 'wszystkie zawodniczki robią to samo'}</span>
        </label>
        {individual && (athletes.length === 0 ? (
          <div className="exf-hint" style={{ marginTop: 8 }}>Ten plan nie ma przypisanych zawodniczek.</div>
        ) : (() => {
          const firstSet = workSets[0] || {}
          const showTempo = !iso && !ecc && !timeMode
          return (
            <div className="exf-table-wrap" style={{ marginTop: 8, maxHeight: 320, overflowY: 'auto' }}>
              <table className="exf-sets">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Zawodniczka</th>
                    <th>Serie</th>
                    <th>{iso ? 'Powt.' : timeMode ? 'Czas (s)' : 'Powt.'}</th>
                    <th>Ciężar</th>
                    {showTempo && <th>Tempo</th>}
                    <th style={{ minWidth: 180 }}>Komentarz</th>
                  </tr>
                </thead>
                <tbody>
                  {athletes.map(a => {
                    const r = indiv[a.id] || EMPTY_INDIV
                    const timeReps = !iso && timeMode
                    return (
                      <tr key={a.id}>
                        <td style={{ textAlign: 'left', fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', paddingRight: 8 }}>{a.full_name}</td>
                        <td><input value={r.sets} onChange={e => updateIndiv(a.id, 'sets', e.target.value)} placeholder={String(workSets.length || 1)} inputMode="numeric" /></td>
                        <td><input value={timeReps ? stripTime(r.reps) : r.reps} onChange={e => updateIndiv(a.id, 'reps', timeReps ? toTime(e.target.value) : e.target.value)} placeholder={(timeReps ? stripTime(firstSet.reps) : firstSet.reps) || '—'} /></td>
                        <td><input value={r.weight} onChange={e => updateIndiv(a.id, 'weight', e.target.value)} placeholder={firstSet.weight_kg || 'kg'} /></td>
                        {showTempo && <td><input value={r.tempo} onChange={e => updateIndiv(a.id, 'tempo', e.target.value)} placeholder={firstSet.tempo || '—'} /></td>}
                        <td><input value={r.comment} onChange={e => updateIndiv(a.id, 'comment', e.target.value)} placeholder={comment.trim() ? 'jak ogólny' : 'komentarz dla niej'} title="Komentarz widoczny tylko dla tej zawodniczki (zastępuje ogólny komentarz ćwiczenia)" style={{ textAlign: 'left' }} /></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        })())}
      </section>

      {/* link + komentarz */}
      <section className="exf-grid2">
        <label className="exf-field">
          <span className="exf-label">Link do filmu / instrukcji</span>
          <input className="exf-input" value={exerciseUrl} onChange={e => setExerciseUrl(e.target.value)} placeholder="https://youtube.com/..." />
        </label>
        <label className="exf-field">
          <span className="exf-label">Komentarz dla zawodniczki</span>
          <textarea className="exf-input" value={comment} onChange={e => setComment(e.target.value)} placeholder="Wskazówki techniczne, zakres ruchu, uwagi..." rows={2} />
        </label>
      </section>

      {saveError && <div className="exf-error">{saveError}</div>}

      <div className="exf-actions">
        {!isNew && (
          <button type="button" className="exf-del" onClick={handleDelete} disabled={saving}>Usuń ćwiczenie</button>
        )}
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={onClose}>Anuluj</Button>
        <Button variant="dark" onClick={handleSave} disabled={saving || !canSave}>
          {saving ? 'Zapisuję...' : isNew ? 'Dodaj ćwiczenie' : 'Zapisz zmiany'}
        </Button>
      </div>
    </div>
  )
}

// Przydział zawodniczek do wariantów ćwiczenia (1a / 1b / 1c...). Każda
// zawodniczka ma dokładnie jeden wybór (radio), więc nikt nie zostaje bez
// wariantu i nikt nie robi dwóch. 1a (bazowe) = wszyscy nieprzypisani gdzie indziej.
function VariantAssignModal({ options, athletes, onSave, onClose }: {
  options: { exercise: BlockExercise; label: string; name: string }[]  // [0] = ćwiczenie bazowe
  athletes: { id: number; full_name: string }[]
  onSave: (assignment: Map<number, number[]>) => Promise<void>       // id wariantu → zawodniczki
  onClose: () => void
}) {
  const base = options[0]
  const [choice, setChoice] = useState<Record<number, number>>(() => {
    const init: Record<number, number> = {}
    for (const a of athletes) {
      const v = options.slice(1).find(o => (o.exercise.variant_athlete_ids || []).includes(a.id))
      init[a.id] = (v ?? base).exercise.id as number
    }
    return init
  })
  const [saving, setSaving] = useState(false)
  const countFor = (id: number) => athletes.filter(a => choice[a.id] === id).length

  async function handleSave() {
    setSaving(true)
    const assignment = new Map<number, number[]>()
    for (const o of options.slice(1)) assignment.set(o.exercise.id as number, athletes.filter(a => choice[a.id] === o.exercise.id).map(a => a.id))
    await onSave(assignment)
    setSaving(false)
    onClose()
  }

  return (
    <Modal
      open
      wide
      onClose={onClose}
      eyebrow="Warianty ćwiczenia"
      title="Kto robi który wariant?"
      sub="Każda zawodniczka robi dokładnie jeden wariant."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Anuluj</Button>
          <Button variant="dark" onClick={handleSave} disabled={saving}>{saving ? 'Zapisuję...' : 'Zapisz przydział'}</Button>
        </>
      }
    >
      {athletes.length === 0 ? (
        <div style={{ color: 'var(--muted)', fontSize: 13, fontFamily: 'var(--font-inter),sans-serif' }}>
          Plan nie ma jeszcze przypisanych zawodniczek — przypisz plan grupie albo zawodniczkom, a potem wybierz warianty.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font-inter),sans-serif', fontSize: 12 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', color: 'var(--muted)', fontSize: 10, textTransform: 'uppercase' }}>Zawodniczka</th>
                {options.map(o => (
                  <th key={o.exercise.id} style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', minWidth: 110 }}>
                    <div style={{ fontWeight: 800, color: o.exercise.variant_of != null ? '#7c3aed' : 'var(--navy-900)' }}>{o.label}</div>
                    <div style={{ fontWeight: 600, color: 'var(--muted)', fontSize: 11 }}>{o.name}</div>
                    <div style={{ fontWeight: 600, color: 'var(--muted-light)', fontSize: 10 }}>{countFor(o.exercise.id as number)} os.</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {athletes.map(a => (
                <tr key={a.id}>
                  <td style={{ padding: '5px 8px', borderBottom: '1px solid var(--border)', fontWeight: 600, color: 'var(--ink)' }}>{a.full_name}</td>
                  {options.map(o => (
                    <td key={o.exercise.id} style={{ textAlign: 'center', padding: '5px 8px', borderBottom: '1px solid var(--border)' }}>
                      <input
                        type="radio"
                        name={`variant-${a.id}`}
                        checked={choice[a.id] === o.exercise.id}
                        onChange={() => setChoice(prev => ({ ...prev, [a.id]: o.exercise.id as number }))}
                        style={{ width: 16, height: 16, accentColor: '#7c3aed', cursor: 'pointer' }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
            {options.map(o => (
              <button key={o.exercise.id} type="button" className="coach-btn coach-btn-ghost coach-btn-small"
                onClick={() => setChoice(Object.fromEntries(athletes.map(a => [a.id, o.exercise.id as number])))}>
                Wszystkie → {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </Modal>
  )
}

export default function PlanEditorClient({ plan, athletes = [], athletesFromPool = false, weeks, days, blocks, exercises, allPlans, allWeeks, allDays, allBlocks }: Props) {
  const router = useRouter()
  const supabase = createClient()
  const catalog = useExerciseCatalog()
  // Plan grupy samodzielnej wraca do zakładki Plan tej grupy, ogólny — do listy planów
  // plan indywidualny wraca do zawodniczki w zakładce Plany
  const backHref = plan.group_id ? `/coach/groups/${plan.group_id}/plan` : (plan as any).athlete_id ? `/coach/plans?a=${(plan as any).athlete_id}` : '/coach/plans'
  const { sidebarCollapsed, setSidebarCollapsed } = usePageMeta()

  const [planName, setPlanName] = useState(plan.name)
  const [planNotes, setPlanNotes] = useState((plan as any).description || '')
  const [savingNotes, setSavingNotes] = useState(false)
  const [notesSaved, setNotesSaved] = useState(false)
  const [savingName, setSavingName] = useState(false)
  const [localWeeks, setLocalWeeks] = useState<Week[]>(weeks)
  const [localDays, setLocalDays] = useState<Day[]>(days)
  const [localBlocks, setLocalBlocks] = useState<Block[]>(blocks)
  const [, setTargetWeeks] = useState<Week[]>(allWeeks)
  const [, setTargetDays] = useState<Day[]>(allDays)
  const [, setTargetBlocks] = useState<Block[]>(allBlocks)
  const [selectedDayId, setSelectedDayId] = useState<number | null>(days[0]?.id || null)
  const [editingExercise, setEditingExercise] = useState<BlockExercise | null>(null)
  const [clipboard, setClipboard] = useState<PlanClipboard | null>(null)
  useEffect(() => {
    // schowek z localStorage (też skopiowany w innej karcie / innym planie)
    const load = () => { try { const raw = localStorage.getItem(CLIPBOARD_KEY); if (raw) setClipboard(JSON.parse(raw)) } catch {} }
    const t = setTimeout(load, 0)
    window.addEventListener('storage', load)
    return () => { clearTimeout(t); window.removeEventListener('storage', load) }
  }, [])
  const [savingPlan, setSavingPlan] = useState(false)
  const [planSaveMessage, setPlanSaveMessage] = useState('')
  const [globalError, setGlobalError] = useState('')
  const [showWellness, setShowWellness] = useState(false)


  function showError(msg: string) {
    setGlobalError(msg)
    setTimeout(() => setGlobalError(''), 6000)
  }

  async function savePlanName() {
    setSavingName(true)
    const { error } = await supabase.from('workout_plans').update({ name: planName }).eq('id', plan.id)
    if (error) showError(`Nie udało się zapisać nazwy planu: ${error.message}`)
    setSavingName(false)
  }

  // Notatki + skróty (panel ℹ️ zawodniczki). Skróty: domyślna lista, edytowalna dla tego planu.
  const [legend, setLegend] = useState<LegendItem[]>(() => resolveLegend((plan as any).legend))
  const [infoOpen, setInfoOpen] = useState(false)
  const [draftNotes, setDraftNotes] = useState('')
  const [draftLegend, setDraftLegend] = useState<LegendItem[]>([])
  function openInfo() { setDraftNotes(planNotes); setDraftLegend(legend.map(l => ({ ...l }))); setInfoOpen(true) }

  async function savePlanNotes() {
    setSavingNotes(true)
    const cleaned = draftLegend.map(l => ({ short: l.short.trim(), full: l.full.trim() })).filter(l => l.short || l.full)
    const payload: Record<string, unknown> = { description: draftNotes.trim() || null, legend: sameAsDefault(cleaned) ? null : cleaned }
    let { error } = await supabase.from('workout_plans').update(payload).eq('id', plan.id)
    if (error && /legend/.test(error.message)) {
      showError('Aby edytować skróty, uruchom w Supabase migrację 202611160002_plan_legend.sql. Notatki zapisano.')
      ;({ error } = await supabase.from('workout_plans').update({ description: payload.description }).eq('id', plan.id))
      if (!error) { setPlanNotes(draftNotes.trim()); setInfoOpen(false) }
      setSavingNotes(false)
      return
    }
    if (error) showError(`Błąd zapisu notatek: ${error.message}`)
    else {
      setPlanNotes(draftNotes.trim()); setLegend(cleaned); setInfoOpen(false)
      setNotesSaved(true); setTimeout(() => setNotesSaved(false), 2500)
    }
    setSavingNotes(false)
  }

  async function saveWholePlan() {
    setSavingPlan(true)
    setPlanSaveMessage('')

    try {
      const { error: planError } = await supabase
        .from('workout_plans')
        .update({ name: planName.trim() || plan.name })
        .eq('id', plan.id)
      if (planError) throw planError

      for (const day of localDays) {
        const { error } = await supabase
          .from('workout_days')
          .update({
            week_id: day.week_id,
            day_name: day.day_name,
            day_order: day.day_order,
          })
          .eq('id', day.id)
        if (error) throw error
      }

      for (const block of localBlocks) {
        const { error } = await supabase
          .from('workout_day_blocks')
          .update({
            day_id: block.day_id,
            block_name: block.block_name,
            block_order: block.block_order,
            rounds: block.rounds,
          })
          .eq('id', block.id)
        if (error) throw error

        for (const exercise of block.workout_block_exercises || []) {
          if (!exercise.id) continue
          const exercisePayload = {
            block_id: exercise.block_id,
            exercise_id: exercise.exercise_id || null,
            exercise_code: exercise.exercise_code || null,
            exercise_order: exercise.exercise_order,
            sets: exercise.sets,
            reps: exercise.reps || null,
            tempo: exercise.tempo || null,
            weight_kg: exercise.weight_kg ?? null,
            rir: exercise.rir ?? null,
            is_warmup: exercise.is_warmup,
            warmup_sets: exercise.is_warmup ? cleanWarmupSets(exercise.warmup_sets || []) : [],
            coach_comment: exercise.coach_comment || null,
            exercise_url: exercise.exercise_url || null,
          }
          let { error: exerciseError } = await supabase
            .from('workout_block_exercises')
            .update(exercisePayload)
            .eq('id', exercise.id)
          if (isWarmupColumnError(exerciseError)) {
            const fallbackResult = await supabase
              .from('workout_block_exercises')
              .update(exercisePayloadWithoutWarmup(exercisePayload))
              .eq('id', exercise.id)
            exerciseError = fallbackResult.error
          }
          if (exerciseError) throw exerciseError
        }
      }

      setPlanSaveMessage('Plan zapisany')
      router.push(backHref)
    } catch (error) {
      const message = error instanceof Error ? error.message : JSON.stringify(error)
      setPlanSaveMessage(message && message !== '{}'
        ? `Blad zapisu: ${message}`
        : 'Nie udalo sie zapisac planu')
    } finally {
      setSavingPlan(false)
    }
  }

  async function addDay(weekId: number) {
    const weekDays = localDays.filter(day => day.week_id === weekId)
    const order = weekDays.length + 1
    const { data } = await supabase
      .from('workout_days')
      .insert({ week_id: weekId, day_name: `Trening ${order}`, day_order: order })
      .select()
      .single()
    if (data) {
      const newDay = data as Day
      setLocalDays(prev => [...prev, newDay])
      setTargetDays(prev => [...prev, newDay])
      setSelectedDayId(newDay.id)
    }
  }

  async function setDayDate(dayId: number, date: string | null) {
    const apply = (list: Day[]) => list.map(day => day.id === dayId ? { ...day, training_date: date } : day)
    setLocalDays(apply)
    const { error } = await supabase.from('workout_days').update({ training_date: date }).eq('id', dayId)
    if (error) {
      showError(/training_date/.test(error.message) ? 'Aby ustawiać daty treningów, uruchom migrację 202611120003 w Supabase.' : `Nie udało się zapisać daty: ${error.message}`)
      return
    }
    setTargetDays(apply)
  }

  async function renameDay(dayId: number, newName: string) {
    const nextName = newName.trim() || 'Trening'
    const { error } = await supabase.from('workout_days').update({ day_name: nextName }).eq('id', dayId)
    if (error) { showError(`Nie udało się zapisać nazwy treningu: ${error.message}`); return }
    setLocalDays(prev => prev.map(day => day.id === dayId ? { ...day, day_name: nextName } : day))
    setTargetDays(prev => prev.map(day => day.id === dayId ? { ...day, day_name: nextName } : day))
  }

  async function saveCoachIntro(dayId: number, intro: string) {
    const value = intro.trim() || null
    const { error } = await supabase.from('workout_days').update({ coach_intro: value }).eq('id', dayId)
    if (error) { showError(`Nie udało się zapisać notatki wstępnej: ${error.message}`); return }
    setLocalDays(prev => prev.map(day => day.id === dayId ? { ...day, coach_intro: value } : day))
    setTargetDays(prev => prev.map(day => day.id === dayId ? { ...day, coach_intro: value } : day))
  }

  async function saveCoachClosing(dayId: number, closing: string) {
    const value = closing.trim() || null
    const { error } = await supabase.from('workout_days').update({ coach_closing: value }).eq('id', dayId)
    if (error) { showError(`Nie udało się zapisać notatki po treningu: ${error.message}`); return }
    setLocalDays(prev => prev.map(day => day.id === dayId ? { ...day, coach_closing: value } : day))
    setTargetDays(prev => prev.map(day => day.id === dayId ? { ...day, coach_closing: value } : day))
  }

  async function deleteDay(dayId: number) {
    if (!confirm('Usunac ten trening razem z blokami i cwiczeniami?')) return
    // CASCADE na FK usuwa bloki i ćwiczenia automatycznie; sessions dostaną workout_day_id = NULL
    const { data: deleted, error } = await supabase.from('workout_days').delete().eq('id', dayId).select('id')
    if (error) { showError(`Błąd usuwania treningu: ${error.message}`); return }
    if (!deleted || deleted.length === 0) {
      showError('Usuwanie zablokowane przez RLS — sprawdź polityki w Supabase Dashboard.')
      return
    }
    setLocalDays(prev => prev.filter(day => day.id !== dayId))
    setLocalBlocks(prev => prev.filter(block => block.day_id !== dayId))
    setTargetDays(prev => prev.filter(day => day.id !== dayId))
    setTargetBlocks(prev => prev.filter(block => block.day_id !== dayId))
    if (selectedDayId === dayId) {
      const nextDay = localDays.find(day => day.id !== dayId)
      setSelectedDayId(nextDay?.id || null)
    }
  }

  // Usunięcie tygodnia razem z treningami (bloki i ćwiczenia kasują się kaskadą; wykonane
  // treningi zawodniczek zostają w historii z workout_day_id = NULL). Dalsze tygodnie
  // przesuwają się o jeden w górę (domyślne nazwy „Tydzień N” idą za numerem).
  async function deleteWeek(weekId: number) {
    const week = localWeeks.find(w => w.id === weekId)
    if (!week) return
    const dayIds = localDays.filter(d => d.week_id === weekId).map(d => d.id)
    const msg = dayIds.length
      ? `Usunąć Tydzień ${week.week_number} razem z ${dayIds.length} ${dayIds.length === 1 ? 'treningiem' : 'treningami'}, blokami i ćwiczeniami? Wykonane treningi zawodniczek zostaną w ich historii.`
      : `Usunąć pusty Tydzień ${week.week_number}?`
    if (!confirm(msg)) return
    if (dayIds.length) {
      const { error: dErr } = await supabase.from('workout_days').delete().in('id', dayIds)
      if (dErr) { showError(`Błąd usuwania treningów tygodnia: ${dErr.message}`); return }
    }
    const { data: deleted, error } = await supabase.from('workout_weeks').delete().eq('id', weekId).select('id')
    if (error) { showError(`Błąd usuwania tygodnia: ${error.message}`); return }
    if (!deleted || deleted.length === 0) { showError('Usuwanie zablokowane przez RLS — sprawdź polityki w Supabase Dashboard.'); return }

    const isDefault = (name?: string | null) => !name || /^Tydzie[nń] \d+$/i.test(name.trim())
    const renamed = new Map<number, { week_number: number; name?: string | null }>()
    for (const w of [...localWeeks].filter(w => w.week_number > week.week_number).sort((a, b) => a.week_number - b.week_number)) {
      const next = { week_number: w.week_number - 1, name: isDefault(w.name) ? `Tydzień ${w.week_number - 1}` : w.name }
      const { error: uErr } = await supabase.from('workout_weeks').update(next).eq('id', w.id)
      if (uErr) { showError(`Nie udało się przenumerować tygodni: ${uErr.message}`); break }
      renamed.set(w.id, next)
    }
    const apply = (list: Week[]) => list.filter(w => w.id !== weekId).map(w => renamed.has(w.id) ? { ...w, ...renamed.get(w.id)! } : w)
    setLocalWeeks(apply)
    setTargetWeeks(apply)
    const gone = new Set(dayIds)
    setLocalDays(prev => prev.filter(d => !gone.has(d.id)))
    setTargetDays(prev => prev.filter(d => !gone.has(d.id)))
    setLocalBlocks(prev => prev.filter(b => !gone.has(b.day_id)))
    setTargetBlocks(prev => prev.filter(b => !gone.has(b.day_id)))
    if (selectedDayId != null && gone.has(selectedDayId)) setSelectedDayId(localDays.find(d => !gone.has(d.id))?.id || null)
  }

  // Tygodnie ustawiają się według daty: numer tygodnia = kolejność dat (najwcześniejszy to
  // Tydzień 1), tygodnie bez daty na końcu w dotychczasowej kolejności. Domyślne nazwy
  // „Tydzień N” idą za numerem, własne nazwy zostają.
  async function renumberWeeks(list: Week[]): Promise<Week[]> {
    const ordered = [...list].sort((a, b) => {
      if (a.start_date && b.start_date) return a.start_date.localeCompare(b.start_date) || a.week_number - b.week_number
      if (a.start_date) return -1
      if (b.start_date) return 1
      return a.week_number - b.week_number
    })
    const isDefault = (name?: string | null) => !name || /^Tydzie[nń] \d+$/i.test(name.trim())
    const changed = ordered.map((w, i) => ({ w, num: i + 1 })).filter(t => t.w.week_number !== t.num)
    // najpierw numery tymczasowe, żeby po drodze nie było dwóch tygodni z tym samym numerem
    for (const { w, num } of changed) {
      const { error } = await supabase.from('workout_weeks').update({ week_number: num + 10000 }).eq('id', w.id)
      if (error) { showError(`Nie udało się ułożyć tygodni według dat: ${error.message}`); return list }
    }
    const next = new Map<number, Week>()
    for (const { w, num } of changed) {
      const patch = { week_number: num, name: isDefault(w.name) ? `Tydzień ${num}` : w.name }
      const { error } = await supabase.from('workout_weeks').update(patch).eq('id', w.id)
      if (error) { showError(`Nie udało się ułożyć tygodni według dat: ${error.message}`); break }
      next.set(w.id, { ...w, ...patch })
    }
    return list.map(w => next.get(w.id) || w)
  }

  async function addWeek(date: string) {
    const nextNum = Math.max(0, ...localWeeks.map(w => w.week_number)) + 1
    const { data: weekData, error: wErr } = await supabase
      .from('workout_weeks')
      .insert({ plan_id: plan.id, week_number: nextNum, name: `Tydzień ${nextNum}`, start_date: date })
      .select()
      .single()

    if (wErr || !weekData) {
      showError(/start_date/.test(wErr?.message || '') ? 'Aby dodawać tygodnie z datą, uruchom migrację 202611210001 w Supabase.' : `Nie udało się dodać tygodnia: ${wErr?.message || ''}`)
      return
    }
    const newWeek = weekData as Week
    const weeks = await renumberWeeks([...localWeeks, newWeek])
    setLocalWeeks(weeks)
    setTargetWeeks(weeks)

    const { data: newDays } = await supabase
      .from('workout_days')
      .insert([
        { week_id: newWeek.id, day_name: 'Trening 1', day_order: 1 },
        { week_id: newWeek.id, day_name: 'Trening 2', day_order: 2 },
      ])
      .select()

    if (newDays) {
      const createdDays = newDays as Day[]
      setLocalDays(prev => [...prev, ...createdDays])
      setTargetDays(prev => [...prev, ...createdDays])
      setSelectedDayId(createdDays[0]?.id || null)
    }
  }

  // Zmiana daty tygodnia — tygodnie od razu układają się na nowo według dat
  async function setWeekDate(weekId: number, date: string | null) {
    const { error } = await supabase.from('workout_weeks').update({ start_date: date }).eq('id', weekId)
    if (error) {
      showError(/start_date/.test(error.message) ? 'Aby ustawiać daty tygodni, uruchom migrację 202611210001 w Supabase.' : `Nie udało się zapisać daty tygodnia: ${error.message}`)
      return
    }
    const weeks = await renumberWeeks(localWeeks.map(w => w.id === weekId ? { ...w, start_date: date } : w))
    setLocalWeeks(weeks)
    setTargetWeeks(weeks)
  }

  async function addBlock(dayId?: number) {
    const targetDay = dayId ?? selectedDayId
    if (!targetDay) return
    const existingBlocks = localBlocks.filter(block => block.day_id === targetDay)
    const order = existingBlocks.length + 1
    const { data } = await supabase
      .from('workout_day_blocks')
      .insert({ day_id: targetDay, block_name: nextBlockName(existingBlocks.length), block_order: order, rounds: 3 })
      .select()
      .single()
    if (data) {
      const newBlock = { ...(data as Block), workout_block_exercises: [] }
      setLocalBlocks(prev => [...prev, newBlock])
      setTargetBlocks(prev => [...prev, newBlock])
    }
  }

  async function deleteBlock(blockId: number) {
    if (!confirm('Usunac ten blok razem z cwiczeniami?')) return
    // CASCADE usuwa ćwiczenia automatycznie
    const { data: deleted, error } = await supabase.from('workout_day_blocks').delete().eq('id', blockId).select('id')
    if (error) { showError(`Błąd usuwania bloku: ${error.message}`); return }
    if (!deleted || deleted.length === 0) {
      showError('Usuwanie zablokowane przez RLS — sprawdź polityki w Supabase Dashboard.')
      return
    }
    setLocalBlocks(prev => prev.filter(block => block.id !== blockId))
    setTargetBlocks(prev => prev.filter(block => block.id !== blockId))
  }

  async function renameBlock(blockId: number, name: string) {
    const nextName = name.trim() || 'Blok'
    const { error } = await supabase.from('workout_day_blocks').update({ block_name: nextName }).eq('id', blockId)
    if (error) { showError(`Nie udało się zapisać nazwy bloku: ${error.message}`); return }
    setLocalBlocks(prev => prev.map(block => block.id === blockId ? { ...block, block_name: nextName } : block))
    setTargetBlocks(prev => prev.map(block => block.id === blockId ? { ...block, block_name: nextName } : block))
  }

  function handleExerciseSave(blockId: number, savedExercise: BlockExercise) {
    setLocalBlocks(prev => prev.map(block => {
      if (block.id !== blockId) return block
      const existing = (block.workout_block_exercises || []).find(exercise => exercise.id === savedExercise.id)
      return {
        ...block,
        workout_block_exercises: existing
          ? (block.workout_block_exercises || []).map(exercise => exercise.id === savedExercise.id ? savedExercise : exercise)
          : [...(block.workout_block_exercises || []), savedExercise],
      }
    }))
    setTargetBlocks(prev => prev.map(block => {
      if (block.id !== blockId) return block
      const existing = (block.workout_block_exercises || []).find(exercise => exercise.id === savedExercise.id)
      return {
        ...block,
        workout_block_exercises: existing
          ? (block.workout_block_exercises || []).map(exercise => exercise.id === savedExercise.id ? savedExercise : exercise)
          : [...(block.workout_block_exercises || []), savedExercise],
      }
    }))
  }

  // Edycja komórki tabeli — od razu w stanie i w bazie (bez czekania na „Zapisz plan")
  async function updateExercise(blockId: number, exercise: BlockExercise, patch: ExercisePatch) {
    // zmiana nazwy → link do filmiku z katalogu ćwiczeń (jeśli nazwa się zgadza)
    if ('exercise_code' in patch && !('exercise_url' in patch)) {
      const l = linkAfterRename(catalog.linkFor, exercise.exercise?.name || exercise.exercise_code, patch.exercise_code, exercise.exercise_url ?? null)
      if (l !== undefined) patch = { ...patch, exercise_url: l }
    }
    const apply = (list: Block[]) => list.map(block => block.id !== blockId ? block : {
      ...block,
      workout_block_exercises: (block.workout_block_exercises || []).map(item => item.id === exercise.id ? { ...item, ...patch } : item),
    })
    setLocalBlocks(apply)
    setTargetBlocks(apply)
    if (!exercise.id) return

    // relacji `exercise` nie zapisujemy — tylko kolumny tabeli
    const { exercise: _rel, ...columns } = patch
    let payload: Record<string, any> = { ...columns }
    if ('warmup_sets' in payload) payload.warmup_sets = payload.is_warmup === false ? [] : cleanWarmupSets(payload.warmup_sets || [])
    let { error } = await supabase.from('workout_block_exercises').update(payload).eq('id', exercise.id)
    if (error && isWorkSetsColumnError(error)) {
      const { work_sets: _w, ...rest } = payload
      payload = rest
      ;({ error } = await supabase.from('workout_block_exercises').update(payload).eq('id', exercise.id))
    }
    if (error && isWarmupColumnError(error)) {
      const { warmup_sets: _ws, ...rest } = payload
      ;({ error } = await supabase.from('workout_block_exercises').update(rest).eq('id', exercise.id))
    }
    if (error) showError(`Nie udało się zapisać zmiany: ${error.message}`)
  }

  function handleExerciseDelete(blockId: number, exerciseId?: number) {
    if (!exerciseId) return
    setLocalBlocks(prev => prev.map(block => block.id === blockId
      ? { ...block, workout_block_exercises: (block.workout_block_exercises || []).filter(exercise => exercise.id !== exerciseId && exercise.variant_of !== exerciseId) }
      : block
    ))
    setTargetBlocks(prev => prev.map(block => block.id === blockId
      ? { ...block, workout_block_exercises: (block.workout_block_exercises || []).filter(exercise => exercise.id !== exerciseId && exercise.variant_of !== exerciseId) }
      : block
    ))
  }

  // ── Przeciąganie w obrębie treningu ──
  // Ćwiczenie (z wariantami) na miejsce innego albo na koniec bloku — numeracja liczy się od nowa
  async function dropExercise(exerciseId: number, fromBlockId: number, toBlockId: number, targetBaseId: number | null) {
    const from = localBlocks.find(b => b.id === fromBlockId)
    const to = localBlocks.find(b => b.id === toBlockId)
    if (!from || !to || from.day_id !== to.day_id) return
    const result = moveExercise(from.workout_block_exercises || [], to.workout_block_exercises || [], exerciseId, fromBlockId, toBlockId, targetBaseId)
    if (!result || result.updates.length === 0) return
    const apply = (list: Block[]) => list.map(b =>
      b.id === toBlockId ? { ...b, workout_block_exercises: result.to }
        : b.id === fromBlockId ? { ...b, workout_block_exercises: result.from }
          : b)
    setLocalBlocks(apply)
    setTargetBlocks(apply)
    const results = await Promise.all(result.updates.map(u =>
      supabase.from('workout_block_exercises').update({ block_id: u.block_id, exercise_order: u.exercise_order }).eq('id', u.id)))
    const failed = results.find(r => r.error)
    if (failed?.error) showError(`Nie udało się zapisać nowej kolejności: ${failed.error.message}`)
  }

  // Cały blok na miejsce innego bloku w tym samym treningu — litery A/B/C liczą się od nowa
  async function dropBlock(blockId: number, targetBlockId: number) {
    const block = localBlocks.find(b => b.id === blockId)
    if (!block) return
    const result = moveBlock(localBlocks.filter(b => b.day_id === block.day_id), blockId, targetBlockId)
    if (!result || result.updates.length === 0) return
    // Domyślne nazwy „Blok A/B/C" idą za nową pozycją; własne nazwy zostają bez zmian
    const renamed = new Map<number, string>()
    result.blocks.forEach((b, i) => {
      const name = (b as Block).block_name
      if (/^Blok [A-Z]$/.test(name || '') && name !== nextBlockName(i)) renamed.set(b.id, nextBlockName(i))
    })
    const newOrder = new Map(result.blocks.map(b => [b.id, b.block_order]))
    const apply = (list: Block[]) => list.map(b => newOrder.has(b.id)
      ? { ...b, block_order: newOrder.get(b.id)!, ...(renamed.has(b.id) ? { block_name: renamed.get(b.id)! } : {}) }
      : b)
    setLocalBlocks(apply)
    setTargetBlocks(apply)
    const changedIds = new Set([...result.updates.map(u => u.id), ...renamed.keys()])
    const results = await Promise.all([...changedIds].map(id =>
      supabase.from('workout_day_blocks').update({ block_order: newOrder.get(id), ...(renamed.has(id) ? { block_name: renamed.get(id) } : {}) }).eq('id', id)))
    const failed = results.find(r => r.error)
    if (failed?.error) showError(`Nie udało się zapisać nowej kolejności bloków: ${failed.error.message}`)
  }

  // ── Warianty ćwiczenia (1a/1b/1c) ──
  const [assignSlot, setAssignSlot] = useState<{ blockId: number; baseId: number } | null>(null)

  // Nowy wariant: formularz ćwiczenia z variant_of → baza; po zapisie od razu przydział zawodniczek
  function addVariant(blockId: number, base: BlockExercise) {
    if (!base.id) return
    setEditingExercise({ block_id: blockId, exercise_order: base.exercise_order, sets: base.sets || 3, is_warmup: false, variant_of: base.id, variant_athlete_ids: [] })
  }

  function slotOptions(blockId: number, baseId: number) {
    const exs = sortWithVariants((localBlocks.find(b => b.id === blockId)?.workout_block_exercises || []).filter(e => e.id === baseId || e.variant_of === baseId))
    const labels = variantLabels(sortWithVariants(localBlocks.find(b => b.id === blockId)?.workout_block_exercises || []))
    const labelOf = (e: BlockExercise) => [...labels.entries()].find(([k]) => k.id === e.id)?.[1] ?? ''
    return exs.map(e => ({ exercise: e, label: labelOf(e), name: formatExerciseName(e.exercise?.name || e.exercise_code || 'Ćwiczenie') }))
  }

  async function saveVariantAssignment(blockId: number, assignment: Map<number, number[]>) {
    for (const [variantId, ids] of assignment) {
      const { error } = await supabase.from('workout_block_exercises').update({ variant_athlete_ids: ids }).eq('id', variantId)
      if (error) {
        showError(/variant_athlete_ids/.test(error.message) ? 'Aby dodawać warianty ćwiczeń, uruchom migrację 202610050003.' : `Nie udało się zapisać przydziału: ${error.message}`)
        return
      }
    }
    const apply = (list: Block[]) => list.map(block => block.id !== blockId ? block : {
      ...block,
      workout_block_exercises: (block.workout_block_exercises || []).map(e => e.id != null && assignment.has(e.id) ? { ...e, variant_athlete_ids: assignment.get(e.id) } : e),
    })
    setLocalBlocks(apply)
    setTargetBlocks(apply)
  }

  async function deleteExercise(blockId: number, exerciseId?: number) {
    if (!exerciseId) return
    const variantCount = (localBlocks.find(b => b.id === blockId)?.workout_block_exercises || []).filter(e => e.variant_of === exerciseId).length
    if (!confirm(variantCount
      ? `Usunąć to ćwiczenie razem z jego wariantami (${variantCount})?`
      : 'Usunąć to ćwiczenie z bloku? (wariant: jego zawodniczki wrócą do ćwiczenia bazowego)')) return
    const { data: deleted, error } = await supabase.from('workout_block_exercises').delete().eq('id', exerciseId).select('id')
    if (error) { showError(`Błąd usuwania ćwiczenia: ${error.message}`); return }
    if (!deleted || deleted.length === 0) {
      showError('Usuwanie zablokowane przez RLS — uruchom SQL z politykami w Supabase Dashboard.')
      return
    }
    handleExerciseDelete(blockId, exerciseId)
  }

  // ── Kopiuj / wklej ──
  // Kopia ćwiczeń (z wariantami) do bloku; startOrder: numeracja dla wklejanych baz (warianty idą za swoją bazą)
  async function insertExerciseCopies(blockId: number, exercises: BlockExercise[], startOrder?: number): Promise<BlockExercise[]> {
    if (exercises.length === 0) return []
    const bases = sortWithVariants(exercises).filter(e => e.variant_of == null)
    const orderOf = new Map<number | undefined, number>(bases.map((b, i) => [b.id, startOrder != null ? startOrder + i : b.exercise_order]))
    const rowFor = (ex: BlockExercise) => ({
      block_id: blockId,
      exercise_id: ex.exercise_id || null,
      exercise_code: ex.exercise_code || null,
      exercise_order: orderOf.get(ex.variant_of ?? ex.id) ?? ex.exercise_order,
      sets: ex.sets,
      reps: ex.reps || null,
      tempo: ex.tempo || null,
      weight_kg: ex.weight_kg ?? null,
      rir: ex.rir ?? null,
      is_warmup: ex.is_warmup,
      warmup_sets: ex.warmup_sets || [],
      coach_comment: ex.coach_comment || null,
      exercise_url: ex.exercise_url || null,
      // osobne wartości serii i ISO — jak w oryginale
      work_sets: ex.work_sets || [],
      iso: !!ex.iso,
      ...(ex.ecc ? { ecc: true } : {}),
      ...(ex.is_individual ? { is_individual: true } : {}),
      iso_type: ex.iso ? (ex.iso_type || null) : null,
    })
    // warianty (1b, 1c...) kopiujemy z przepiętym variant_of na nowe ćwiczenia bazowe
    let { data: exData, error: exErr, idMap } = await insertExercisesWithVariants(supabase, exercises, rowFor)
    if (exErr && (isWorkSetsColumnError(exErr) || isIsoColumnError(exErr))) {
      // brak kolumn work_sets / iso w bazie — skopiuj bez nich (usuń to, co już weszło)
      if (exData.length) await supabase.from('workout_block_exercises').delete().in('id', exData.map((e: any) => e.id))
      ;({ data: exData, error: exErr, idMap } = await insertExercisesWithVariants(supabase, exercises, ex => exercisePayloadWithoutIso(exercisePayloadWithoutWorkSets(rowFor(ex)))))
    }
    if (exErr) showError(`Nie udało się skopiować ćwiczeń: ${exErr.message}`)
    // indywidualne parametry zawodniczek (serie, powt., ciężar, tempo, komentarz) jadą z kopią
    const ovErr = await copyExerciseOverrides(supabase, idMap)
    if (ovErr) showError(`Ćwiczenia skopiowane, ale bez indywidualnych parametrów: ${ovErr.message}`)
    return (exData as BlockExercise[]) || []
  }

  async function insertBlockCopy(source: Block, dayId: number, fixedOrder?: number): Promise<Block | null> {
    const order = fixedOrder ?? Math.max(0, ...localBlocks.filter(b => b.day_id === dayId).map(b => b.block_order)) + 1
    const { data: blockData, error } = await supabase
      .from('workout_day_blocks')
      .insert({ day_id: dayId, block_name: source.block_name, block_order: order, rounds: source.rounds })
      .select()
      .single()
    if (error || !blockData) { showError(`Nie udało się wkleić bloku: ${error?.message || ''}`); return null }
    const copied = await insertExerciseCopies((blockData as Block).id, source.workout_block_exercises || [])
    return { ...(blockData as Block), workout_block_exercises: copied }
  }

  function saveClipboard(next: PlanClipboard) {
    setClipboard(next)
    try { localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(next)) } catch {}
  }

  function copyBlockToClipboard(block: Block) {
    saveClipboard({ kind: 'block', block: { ...block, workout_block_exercises: [...(block.workout_block_exercises || [])] } })
  }

  // ćwiczenia bazowe po id — warianty jadą razem ze swoją bazą
  function copyExercisesToClipboard(blockId: number, baseIds: number[]) {
    const all = localBlocks.find(b => b.id === blockId)?.workout_block_exercises || []
    const ids = new Set(baseIds)
    const picked = all.filter(e => (e.id != null && ids.has(e.id)) || (e.variant_of != null && ids.has(e.variant_of)))
    if (picked.length) saveClipboard({ kind: 'exercises', exercises: picked })
  }

  // Cały trening (bloki + ćwiczenia + wiadomości trenera) — wklejany jako nowy trening w wybranym tygodniu
  function copyDayToClipboard(dayId: number) {
    const day = localDays.find(d => d.id === dayId)
    if (!day) return
    const dayBlocks = localBlocks
      .filter(b => b.day_id === dayId)
      .sort((a, b) => a.block_order - b.block_order)
      .map(b => ({ ...b, workout_block_exercises: [...(b.workout_block_exercises || [])] }))
    saveClipboard({ kind: 'day', day: { ...day }, blocks: dayBlocks })
  }

  async function pasteDay(weekId: number) {
    if (clipboard?.kind !== 'day') return
    const src = clipboard.day
    const weekDays = localDays.filter(d => d.week_id === weekId)
    const order = Math.max(0, ...weekDays.map(d => d.day_order)) + 1
    const row: Record<string, unknown> = { week_id: weekId, day_name: `${src.day_name || 'Trening'} (kopia)`, day_order: order }
    if (src.coach_intro) row.coach_intro = src.coach_intro
    if (src.coach_closing) row.coach_closing = src.coach_closing
    const { data, error } = await supabase.from('workout_days').insert(row).select().single()
    if (error || !data) { showError(`Nie udało się wkleić treningu: ${error?.message || ''}`); return }
    const newDay = data as Day
    setLocalDays(prev => [...prev, newDay])
    setTargetDays(prev => [...prev, newDay])
    setSelectedDayId(newDay.id)
    const copied: Block[] = []
    for (const [i, b] of clipboard.blocks.entries()) {
      const nb = await insertBlockCopy(b, newDay.id, i + 1)
      if (nb) copied.push(nb)
    }
    if (copied.length) {
      setLocalBlocks(prev => [...prev, ...copied])
      setTargetBlocks(prev => [...prev, ...copied])
    }
    setTimeout(() => document.getElementById(`day-${newDay.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100)
  }

  async function pasteBlock(dayId: number) {
    if (clipboard?.kind !== 'block') return
    const newBlock = await insertBlockCopy(clipboard.block, dayId)
    if (!newBlock) return
    setLocalBlocks(prev => [...prev, newBlock])
    setTargetBlocks(prev => [...prev, newBlock])
  }

  async function pasteExercises(blockId: number) {
    if (clipboard?.kind !== 'exercises') return
    const existing = localBlocks.find(b => b.id === blockId)?.workout_block_exercises || []
    const start = Math.max(0, ...existing.map(e => e.exercise_order)) + 1
    const copied = await insertExerciseCopies(blockId, clipboard.exercises, start)
    if (copied.length === 0) return
    const apply = (list: Block[]) => list.map(b => b.id === blockId ? { ...b, workout_block_exercises: [...(b.workout_block_exercises || []), ...copied] } : b)
    setLocalBlocks(apply)
    setTargetBlocks(apply)
  }

  return (
    <>
      <ExerciseCatalogDatalist items={catalog.items} />
      <SetPageMeta title={plan.name} backHref={backHref} backLabel={plan.group_id ? "Plan grupy" : "Plany"} sidebarCollapsible />

      <div className="coach-content">
        {globalError && (
          <div style={{ position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 200, background: '#fef2f2', border: '1.5px solid #c23b3b', borderRadius: 12, padding: '0.75rem 1.25rem', color: '#c23b3b', fontWeight: 700, fontFamily: 'var(--font-inter),sans-serif', fontSize: '0.86rem', boxShadow: 'var(--shadow)', maxWidth: 520, width: 'calc(100vw - 2rem)', textAlign: 'center' }}>
            {globalError}
          </div>
        )}

        {showWellness && (
          <PlanWellnessConfig planId={plan.id} onClose={() => setShowWellness(false)} />
        )}

        <div className="coach-editor-hero">
          <div className="coach-editor-hero-left" style={{ flex: 1, minWidth: 240 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
              <button
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
                title={sidebarCollapsed ? 'Pokaż menu' : 'Zwiń menu — więcej miejsca'}
                style={{ flexShrink: 0, width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(255,255,255,0.25)', background: 'rgba(255,255,255,0.08)', color: 'var(--gold-light)', borderRadius: 6, outline: 'none' }}
              >
                {sidebarCollapsed ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />}
              </button>
              <div className="coach-eyebrow" style={{ margin: 0 }}>Edytor planu</div>
            </div>
            <input
              value={planName}
              onChange={event => setPlanName(event.target.value)}
              onBlur={savePlanName}
              style={{ display: 'block', width: '100%', background: 'transparent', border: 'none', outline: 'none', color: '#fff', fontWeight: 600, fontSize: 20, margin: '2px 0 10px', fontFamily: 'inherit' }}
            />
            <div className="coach-editor-notes-row" style={{ alignItems: 'center' }}>
              <button className="coach-btn coach-btn-small" onClick={openInfo} style={{ flexShrink: 0, background: 'transparent', color: '#fff', border: '1px solid rgba(255,255,255,0.35)', boxShadow: 'none' }} title="Co zawodniczki widzą w panelu ℹ️ podczas treningu">
                ℹ️ Notatki i skróty dla zawodniczek
              </button>
              <button className="coach-btn coach-btn-small" onClick={() => setShowWellness(true)} style={{ flexShrink: 0, background: 'transparent', color: '#fff', border: '1px solid rgba(255,255,255,0.35)', boxShadow: 'none' }} title="Skonfiguruj pola gotowości do treningu">
                <ClipboardList size={14} /> Feedback treningowy
              </button>
              <span style={{ fontFamily: 'var(--font-inter),sans-serif', fontSize: 11, color: '#aeb7cc' }}>
                {notesSaved ? '✓ Zapisano' : ''}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5 }}>
            <div className="coach-editor-hero-right">
              <button className="coach-btn coach-btn-dark" onClick={saveWholePlan} disabled={savingPlan} style={{ minWidth: 126 }}>
                {savingPlan ? 'Zapisuje...' : 'Zapisz plan'}
              </button>
            </div>
            <div className="coach-editor-status">
              {planSaveMessage || (savingName ? 'zapisuje nazwe...' : 'gotowy do zapisu')}
            </div>
          </div>
        </div>

        {infoOpen && (
          <Modal
            open
            wide
            onClose={() => setInfoOpen(false)}
            eyebrow="Panel ℹ️ zawodniczki"
            title="Notatki i skróty dla tego planu"
            sub="Zawodniczka widzi je podczas treningu po kliknięciu ℹ️. Domyślne skróty możesz zmienić tylko w tym planie."
            footer={
              <>
                <Button variant="ghost" onClick={() => setInfoOpen(false)}>Anuluj</Button>
                <Button variant="dark" onClick={savePlanNotes} disabled={savingNotes}>{savingNotes ? 'Zapisuję…' : 'Zapisz'}</Button>
              </>
            }
          >
            <div style={{ fontFamily: 'var(--font-inter),sans-serif', fontSize: 10.5, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--muted-light)', marginBottom: 6 }}>Notatki od trenera</div>
            <textarea
              value={draftNotes}
              onChange={e => setDraftNotes(e.target.value)}
              rows={3}
              placeholder="np. przerwy 90 s między seriami, rozgrzewka 10 min…"
              style={{ width: '100%', boxSizing: 'border-box', border: '1.5px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontFamily: 'var(--font-inter),sans-serif', fontSize: 13, resize: 'vertical', outline: 'none' }}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '16px 0 6px' }}>
              <span style={{ fontFamily: 'var(--font-inter),sans-serif', fontSize: 10.5, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--muted-light)' }}>Skróty</span>
              {!sameAsDefault(draftLegend) && (
                <button type="button" onClick={() => setDraftLegend(DEFAULT_LEGEND.map(l => ({ ...l })))} style={{ border: 'none', background: 'none', color: 'var(--gold)', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>↺ Przywróć domyślne</button>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {draftLegend.map((l, i) => (
                <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input value={l.short} onChange={e => setDraftLegend(prev => prev.map((x, k) => k === i ? { ...x, short: e.target.value } : x))} placeholder="skrót"
                    style={{ width: 90, flexShrink: 0, border: '1.5px solid var(--border)', borderRadius: 7, padding: '6px 8px', fontFamily: 'var(--font-inter),sans-serif', fontSize: 13, fontWeight: 700, outline: 'none' }} />
                  <input value={l.full} onChange={e => setDraftLegend(prev => prev.map((x, k) => k === i ? { ...x, full: e.target.value } : x))} placeholder="znaczenie"
                    style={{ flex: 1, minWidth: 0, border: '1.5px solid var(--border)', borderRadius: 7, padding: '6px 8px', fontFamily: 'var(--font-inter),sans-serif', fontSize: 13, outline: 'none' }} />
                  <button type="button" onClick={() => setDraftLegend(prev => prev.filter((_, k) => k !== i))} title="Usuń skrót" style={{ border: 'none', background: 'none', color: 'var(--muted)', cursor: 'pointer', padding: 4 }}><X size={14} /></button>
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setDraftLegend(prev => [...prev, { short: '', full: '' }])} className="coach-add-injury-btn" style={{ marginTop: 8 }}>＋ Dodaj skrót</button>
          </Modal>
        )}

        {/* Pełna edycja / dodawanie ćwiczenia (biblioteka, ISO, osobne serie, rozgrzewka) */}
        {editingExercise && (
          <Modal
            open
            wide
            onClose={() => setEditingExercise(null)}
            eyebrow={(() => {
              const block = localBlocks.find(b => b.id === editingExercise.block_id)
              const day = localDays.find(d => d.id === block?.day_id)
              return [day?.day_name, block?.block_name].filter(Boolean).join(' · ') || 'Ćwiczenie'
            })()}
            title={editingExercise.id ? 'Edytuj ćwiczenie' : editingExercise.variant_of != null ? 'Dodaj wariant ćwiczenia' : 'Dodaj ćwiczenie'}
          >
            <ExerciseEditForm
              key={editingExercise.id ?? `new-${editingExercise.block_id}`}
              exercise={editingExercise}
              exercises={exercises}
              athletes={(() => {
                // wariant: tylko jego zawodniczki; ćwiczenie z wariantami (a): reszta grupy
                const ex = editingExercise
                if (ex.variant_of != null) return athletes.filter(a => (ex.variant_athlete_ids || []).includes(a.id))
                const siblings = (localBlocks.find(b => b.id === ex.block_id)?.workout_block_exercises || []).filter(v => ex.id != null && v.variant_of === ex.id)
                const taken = new Set(siblings.flatMap(v => v.variant_athlete_ids || []))
                return athletes.filter(a => !taken.has(a.id))
              })()}
              linkFor={catalog.linkFor}
              onSave={(saved, variants) => {
                handleExerciseSave(editingExercise.block_id, saved)
                for (const v of variants || []) handleExerciseSave(editingExercise.block_id, v)
                // dodane od razu warianty „albo” — wybór, kto robi który
                if (variants?.length && saved.id) setAssignSlot({ blockId: editingExercise.block_id, baseId: saved.id })
                // nowy wariant — od razu wybór, kto go robi
                if (!editingExercise.id && saved.variant_of != null) setAssignSlot({ blockId: editingExercise.block_id, baseId: saved.variant_of })
                setEditingExercise(null)
              }}
              onDelete={() => { handleExerciseDelete(editingExercise.block_id, editingExercise.id); setEditingExercise(null) }}
              onClose={() => setEditingExercise(null)}
            />
          </Modal>
        )}

        <PlanTableView
          plan={plan}
          weeks={localWeeks}
          days={localDays}
          blocks={localBlocks}
          onUpdateExercise={updateExercise}
          onAddWeek={addWeek}
          onSetWeekDate={setWeekDate}
          onDeleteWeek={deleteWeek}
          onAddDay={addDay}
          onRenameDay={renameDay}
          onSetDayDate={setDayDate}
          onDeleteDay={deleteDay}
          onSaveDayMessage={(dayId, field, value) => field === 'coach_intro' ? saveCoachIntro(dayId, value) : saveCoachClosing(dayId, value)}
          onAddBlock={addBlock}
          onRenameBlock={renameBlock}
          clipboard={clipboard ? (clipboard.kind === 'block' ? { kind: 'block', name: clipboard.block.block_name } : clipboard.kind === 'day' ? { kind: 'day', name: clipboard.day.day_name } : { kind: 'exercises', count: clipboard.exercises.filter(e => e.variant_of == null).length }) : null}
          onCopyDay={copyDayToClipboard}
          onPasteDay={pasteDay}
          onCopyBlockToClipboard={copyBlockToClipboard}
          onCopyExercises={copyExercisesToClipboard}
          onPasteBlock={pasteBlock}
          onPasteExercises={pasteExercises}
          onDeleteBlock={deleteBlock}
          onAddExercise={blockId => setEditingExercise({ block_id: blockId, exercise_order: (localBlocks.find(b => b.id === blockId)?.workout_block_exercises?.length ?? 0) + 1, sets: 3, is_warmup: false })}
          onEditExercise={(blockId, exercise) => setEditingExercise({ ...exercise, block_id: blockId })}
          onDeleteExercise={deleteExercise}
          athletes={athletes}
          teamSkipEnabled={!athletesFromPool && athletes.length > 0}
          onAddVariant={addVariant}
          onDropExercise={dropExercise}
          onDropBlock={dropBlock}
          onAssignVariants={(blockId, baseId) => setAssignSlot({ blockId, baseId })}
        />

        {assignSlot && (
          <VariantAssignModal
            key={`${assignSlot.blockId}-${assignSlot.baseId}`}
            options={slotOptions(assignSlot.blockId, assignSlot.baseId)}
            athletes={athletes}
            onSave={assignment => saveVariantAssignment(assignSlot.blockId, assignment)}
            onClose={() => setAssignSlot(null)}
          />
        )}
      </div>
    </>
  )
}
