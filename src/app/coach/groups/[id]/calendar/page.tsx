export const dynamic = 'force-dynamic'

// src/app/coach/groups/[id]/calendar/page.tsx
// Zakładka „Kalendarz" w profilu drużyny — ten sam kalendarz co /coach/calendar
// (tabela calendar_events), zawężony do wydarzeń tej grupy. Wpisy z kalendarza
// ogólnego pojawiają się tu automatycznie i odwrotnie.
import { redirect } from 'next/navigation'
import { createClient } from '@/utils/supabase/server'
import { normalizeCountdown, normalizeEvent } from '@/lib/coach/calendar'
import CalendarClient from '@/app/coach/calendar/CalendarClient'

interface Props {
  params: Promise<{ id: string }>
}

export default async function GroupCalendarPage({ params }: Props) {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) redirect('/login')
  if (user.email !== 'cheerlevelup@gmail.com') redirect('/athlete')

  const { id } = await params
  const groupId = parseInt(id)

  const { data: group } = await supabase.from('groups').select('*').eq('id', groupId).single()
  if (!group) redirect('/coach/groups')

  const [{ data: groups }, { data: events, error: evErr }, { data: countdowns }, { data: athletes }] = await Promise.all([
    supabase.from('groups').select('id, name, sort_order').order('sort_order', { ascending: true }),
    supabase.from('calendar_events').select('*').order('start_date', { ascending: true }),
    supabase.from('calendar_countdowns').select('*').order('sort_order', { ascending: true }),
    supabase.from('athletes').select('id, archived').eq('group_id', groupId),
  ])

  return (
    <CalendarClient
      groups={(groups || []).map((g) => ({ id: Number(g.id), name: g.name, sort_order: g.sort_order }))}
      initialEvents={(events || []).map(normalizeEvent)}
      initialCountdowns={(countdowns || []).map(normalizeCountdown)}
      loadError={evErr ? evErr.message : null}
      scopeGroup={{ group: { ...group, id: Number(group.id) }, athletesCount: (athletes || []).filter((a: any) => !a.archived).length }}
    />
  )
}
