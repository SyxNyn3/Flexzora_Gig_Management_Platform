import React, { useState, useEffect } from 'react';
import { Calendar, momentLocalizer, View, Views } from 'react-big-calendar';
import moment from 'moment';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuth } from '@/contexts/AuthContext';
import { DatabaseService } from '@/lib/supabase';
import { Gig } from '@/lib/types';
import { useCalendarEvents } from '@/hooks/useSupabaseQuery';
import { 
  Calendar as CalendarIcon,
  MapPin,
  Clock,
  Users,
  DollarSign,
  Plus,
  Bell,
  FileText,
  Save,
  Trash2
} from 'lucide-react';
import { format } from 'date-fns';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import ConnectNudge from '@/components/integrations/ConnectNudge';
import { PageShell, PageHeader } from '@/components/layout/PageShell';
import 'react-big-calendar/lib/css/react-big-calendar.css';

// Helper functions for date calculations
function startOfWeek(date: Date): Date {
  const result = new Date(date);
  const day = result.getDay();
  const diff = result.getDate() - day + (day === 0 ? -6 : 1); // Adjust when day is Sunday
  result.setDate(diff);
  result.setHours(0, 0, 0, 0);
  return result;
}

function endOfWeek(date: Date): Date {
  const result = startOfWeek(date);
  result.setDate(result.getDate() + 6);
  result.setHours(23, 59, 59, 999);
  return result;
}

// Fetch window must cover everything the active view can render. The old
// code fetched only the current week, so an event created while looking at
// another month was saved but never loaded — invisible in every view.
function fetchRange(view: View, date: Date): [string, string] {
  switch (view) {
    case Views.MONTH: {
      const ms = new Date(date.getFullYear(), date.getMonth(), 1);
      const me = new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999);
      return [startOfWeek(ms).toISOString(), endOfWeek(me).toISOString()];
    }
    case Views.WEEK:
      return [startOfWeek(date).toISOString(), endOfWeek(date).toISOString()];
    case Views.DAY: {
      const s = new Date(date); s.setHours(0, 0, 0, 0);
      const e = new Date(date); e.setHours(23, 59, 59, 999);
      return [s.toISOString(), e.toISOString()];
    }
    case Views.AGENDA:
    default: {
      // Agenda lists forward from the current date — cover ~9 months ahead.
      const s = new Date(date.getFullYear(), date.getMonth() - 3, 1);
      const e = new Date(date.getFullYear(), date.getMonth() + 6, 0, 23, 59, 59, 999);
      return [s.toISOString(), e.toISOString()];
    }
  }
}

const localizer = momentLocalizer(moment);

interface CalendarEvent {
  id: string;
  title: string;
  start: Date;
  end: Date;
  resource: Gig | CalendarNote | CalendarReminder;
  status: string;
  type: 'gig' | 'note' | 'reminder';
}

interface CalendarNote {
  id: string;
  title: string;
  content: string;
  date: string;
  color: string;
  created_at: string;
}

interface CalendarReminder {
  id: string;
  title: string;
  description: string;
  date: string;
  time: string;
  priority: 'low' | 'medium' | 'high';
  completed: boolean;
  created_at: string;
}

const CalendarView: React.FC = () => {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [showEventDialog, setShowEventDialog] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  // UI-4: below sm the month grid is unusable one-handed — default to the
  // agenda list (react-big-calendar's built-in view, no new deps). Users can
  // still switch to Month/Week/Day manually at any width.
  const [currentView, setCurrentView] = useState<View>(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches
      ? Views.AGENDA
      : Views.MONTH,
  );
  const [currentDate, setCurrentDate] = useState(new Date());

  // Fetch calendar events from Supabase — range follows the active view so
  // every rendered day has its events loaded.
  const [rangeStart, rangeEnd] = fetchRange(currentView, currentDate);
  const { data: dbEvents = [], loading: eventsLoading, refetch: refetchEvents } = useCalendarEvents(
    profile?.id || '',
    rangeStart,
    rangeEnd
  );

  // Add item form state
  const [addType, setAddType] = useState<'note' | 'reminder'>('note');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [reminderTime, setReminderTime] = useState('09:00');
  const [reminderPriority, setReminderPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [noteColor, setNoteColor] = useState('#3B82F6');

  useEffect(() => {
    if (profile) {
      // Calendar events are already loaded via useCalendarEvents hook
    }
  }, [profile]);

  // Convert database events to calendar events
  useEffect(() => {
    // Always rebuild — guarding on length>0 left the last-deleted event
    // rendered until a full reload.
    const formattedEvents: CalendarEvent[] = (dbEvents || []).map(event => ({
      id: event.id,
      title: event.title,
      start: new Date(event.start_time),
      end: event.end_time ? new Date(event.end_time) : new Date(event.start_time),
      resource: event,
      // Gig status lives in metadata.status, not a top-level field.
      status: (event.metadata as { status?: string } | null)?.status ?? (event.event_type === 'gig' ? 'confirmed' : 'note'),
      type: event.event_type as 'gig' | 'note' | 'reminder',
    }));
    setCalendarEvents(formattedEvents);
  }, [dbEvents]);

  const handleSelectEvent = (event: CalendarEvent) => {
    setSelectedEvent(event);
    setShowEventDialog(true);
  };

  const handleSelectSlot = ({ start }: { start: Date }) => {
    setSelectedDate(start);
    setShowAddDialog(true);
  };

  const handleNavigate = (date: Date) => {
    setCurrentDate(date);
  };

  const handleViewChange = (view: View) => {
    setCurrentView(view);
  };

  const addNote = async () => {
    if (!title.trim() || !selectedDate) {
      toast.error('Please fill in all required fields');
      return;
    }

    if (!profile) {
      toast.error('User not logged in');
      return;
    }

    try {
      const eventData = {
        user_id: profile.id,
        title: `📝 ${title}`,
        description: content,
        event_type: 'note' as const,
        start_time: new Date(`${format(selectedDate, 'yyyy-MM-dd')}T09:00:00`).toISOString(),
        end_time: new Date(`${format(selectedDate, 'yyyy-MM-dd')}T09:30:00`).toISOString(),
        all_day: false,
        color: noteColor,
        metadata: {
          type: 'note',
          content: content,
          color: noteColor
        }
      };
      
      const { error } = await DatabaseService.createCalendarEvent(eventData);
      
      if (error) {
        throw new Error(error);
      }
      
      // Refetch events to update the calendar
      await refetchEvents();
      resetForm();
      setShowAddDialog(false);
      toast.success('Note added successfully!');
    } catch (error) {
      console.error('Error adding note:', error);
      toast.error((error as Error).message || 'Failed to add note');
    }
  };

  const addReminder = async () => {
    if (!title.trim() || !selectedDate) {
      toast.error('Please fill in all required fields');
      return;
    }

    if (!profile) {
      toast.error('User not logged in');
      return;
    }

    try {
      const eventData = {
        user_id: profile.id,
        title: `🔔 ${title}`,
        description: content,
        event_type: 'reminder' as const,
        start_time: new Date(`${format(selectedDate, 'yyyy-MM-dd')}T${reminderTime}:00`).toISOString(),
        // Zero-duration events (end === start) don't render in
        // react-big-calendar — give reminders a 30-minute slot like notes.
        end_time: new Date(new Date(`${format(selectedDate, 'yyyy-MM-dd')}T${reminderTime}:00`).getTime() + 30 * 60000).toISOString(),
        all_day: false,
        color: getPriorityColor(reminderPriority),
        metadata: {
          type: 'reminder',
          time: reminderTime,
          priority: reminderPriority,
          completed: false,
          description: content
        }
      };
      
      const { error } = await DatabaseService.createCalendarEvent(eventData);
      
      if (error) {
        throw new Error(error);
      }
      
      // Refetch events to update the calendar
      await refetchEvents();
      resetForm();
      setShowAddDialog(false);
      toast.success('Reminder added successfully!');
    } catch (error) {
      console.error('Error adding reminder:', error);
      toast.error((error as Error).message || 'Failed to add reminder');
    }
  };

  const getPriorityColor = (priority: 'low' | 'medium' | 'high') => {
    switch (priority) {
      case 'high': return 'hsl(var(--destructive))';
      case 'medium': return 'hsl(var(--warning))';
      case 'low': return 'hsl(var(--success))';
      default: return 'hsl(var(--secondary))';
    }
  };

  const deleteItem = async (event: CalendarEvent) => {
    try {
      const { error } = await DatabaseService.deleteCalendarEvent(event.id);
      
      if (error) {
        throw new Error(error);
      }
      
      // Refetch events to update the calendar
      await refetchEvents();
      setShowEventDialog(false);
      toast.success(`${event.type === 'note' ? 'Note' : 'Reminder'} deleted successfully!`);
    } catch (error) {
      console.error('Error deleting event:', error);
      toast.error((error as Error).message || 'Failed to delete event');
    }
  };

  const toggleReminderComplete = async (event: CalendarEvent) => {
    try {
      const metadata = (event.resource as CalendarReminder & { metadata?: { completed?: boolean } }).metadata || {};
      const currentCompleted = metadata.completed || false;
      const updates = {
        metadata: {
          ...metadata,
          completed: !currentCompleted
        }
      };
      
      const { error } = await DatabaseService.updateCalendarEvent(event.id, updates);
      
      if (error) {
        throw new Error(error);
      }
      
      // Refetch events to update the calendar
      await refetchEvents();
      toast.success('Reminder updated!');
    } catch (error) {
      console.error('Error updating reminder:', error);
      toast.error((error as Error).message || 'Failed to update reminder');
    }
  };

  const resetForm = () => {
    setTitle('');
    setContent('');
    setReminderTime('09:00');
    setReminderPriority('medium');
    setNoteColor('#3B82F6');
  };

  const eventStyleGetter = (event: CalendarEvent) => {
    let backgroundColor = 'hsl(var(--secondary))';
    
    if (event.type === 'note') {
      backgroundColor = (event.resource as CalendarNote).color;
    } else if (event.type === 'reminder') {
      const reminder = event.resource as CalendarReminder & { metadata?: { completed?: boolean } };
      // Completion is stored in metadata.completed — the top-level field
      // never existed, so completed reminders never rendered gray.
      if (reminder.metadata?.completed) {
        backgroundColor = 'hsl(var(--muted-foreground))'; // Gray for completed
      } else {
        switch (reminder.priority) {
          case 'high': backgroundColor = 'hsl(var(--destructive))'; break;
          case 'medium': backgroundColor = 'hsl(var(--warning))'; break;
          case 'low': backgroundColor = 'hsl(var(--success))'; break;
        }
      }
    } else {
      // Gig events
      switch (event.status) {
        case 'published': backgroundColor = 'hsl(var(--secondary))'; break;
        case 'in_progress': backgroundColor = 'hsl(var(--success))'; break;
        case 'completed': backgroundColor = 'hsl(var(--muted-foreground))'; break;
        case 'accepted': backgroundColor = 'hsl(var(--success))'; break;
      }
    }

    return {
      style: {
        backgroundColor,
        borderRadius: '4px',
        opacity: 0.8,
        color: 'white',
        border: '0px',
        display: 'block',
      },
    };
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'published': return 'bg-primary/15 text-primary';
      case 'in_progress': return 'bg-success/15 text-success';
      case 'completed': return 'bg-muted text-foreground/90';
      case 'accepted': return 'bg-success text-success';
      case 'note': return 'bg-secondary/15 text-secondary';
      case 'high': return 'bg-destructive/15 text-destructive';
      case 'medium': return 'bg-primary/15 text-primary';
      case 'low': return 'bg-success/15 text-success';
      default: return 'bg-muted text-foreground/90';
    }
  };

  if (eventsLoading && !profile) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }

  return (
    <PageShell width="wide">
      {/* Header */}
      <PageHeader
        className="mb-8"
        title="Calendar"
        subtitle={
          profile?.role === 'worker'
            ? 'View your scheduled gigs, notes, and reminders'
            : 'Manage your company\'s gig schedule and planning'
        }
      />

      {/* One-time connect prompt — hidden once a grant exists */}
      <div className="mb-6">
        <ConnectNudge />
      </div>

      {/* Calendar */}
      <Card>
        <CardContent className="p-6">
          {/* UI-4: cap calendar height at 70vh on short viewports so the
              grid never overflows the screen on mobile. */}
          <div style={{ height: 'min(600px, 70vh)' }}>
            <Calendar
              localizer={localizer}
              events={calendarEvents}
              startAccessor="start"
              endAccessor="end"
              onSelectEvent={handleSelectEvent}
              onSelectSlot={handleSelectSlot}
              onNavigate={handleNavigate}
              onView={handleViewChange}
              view={currentView}
              date={currentDate}
              eventPropGetter={eventStyleGetter}
              selectable
              popup
              views={[Views.MONTH, Views.WEEK, Views.DAY, Views.AGENDA]}
              step={60}
              showMultiDayTimes
              components={{
                toolbar: (props) => (
                  <div className="flex justify-between items-center mb-4 p-4 bg-muted/50 rounded-lg">
                    <div className="flex items-center space-x-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => props.onNavigate('PREV')}
                      >
                        ←
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => props.onNavigate('TODAY')}
                      >
                        Today
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => props.onNavigate('NEXT')}
                      >
                        →
                      </Button>
                    </div>
                    
                    <h2 className="text-xl font-semibold">
                      {props.label}
                    </h2>
                    
                    <div className="flex space-x-1">
                      {[
                        { view: Views.MONTH, label: 'Month' },
                        { view: Views.WEEK, label: 'Week' },
                        { view: Views.DAY, label: 'Day' },
                        { view: Views.AGENDA, label: 'Agenda' },
                      ].map(({ view, label }) => (
                        <Button
                          key={view}
                          variant={currentView === view ? 'default' : 'outline'}
                          size="sm"
                          onClick={() => props.onView(view)}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                  </div>
                ),
              }}
            />
          </div>
          
          {/* Legend */}
          <div className="mt-4 p-4 bg-muted/50 rounded-lg">
            <h3 className="font-medium mb-2">Legend</h3>
            <div className="flex flex-wrap gap-4 text-sm">
              <div className="flex items-center">
                <div className="w-4 h-4 bg-primary rounded mr-2"></div>
                <span>Gigs</span>
              </div>
              <div className="flex items-center">
                <div className="w-4 h-4 bg-success rounded mr-2"></div>
                <span>In Progress</span>
              </div>
              <div className="flex items-center">
                <div className="w-4 h-4 bg-secondary rounded mr-2"></div>
                <span>Notes</span>
              </div>
              <div className="flex items-center">
                <div className="w-4 h-4 bg-amber rounded mr-2"></div>
                <span>Reminders</span>
              </div>
              <div className="flex items-center">
                <div className="w-4 h-4 bg-muted-foreground rounded mr-2"></div>
                <span>Completed</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Event Details Dialog */}
      <Dialog open={showEventDialog} onOpenChange={setShowEventDialog}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="flex items-center space-x-2">
              {selectedEvent?.type === 'gig' && <CalendarIcon className="h-5 w-5" />}
              {selectedEvent?.type === 'note' && <FileText className="h-5 w-5" />}
              {selectedEvent?.type === 'reminder' && <Bell className="h-5 w-5" />}
              <span>{selectedEvent?.title}</span>
            </DialogTitle>
            <DialogDescription>
              {selectedEvent?.type === 'gig' && 'Gig details and information'}
              {selectedEvent?.type === 'note' && 'Note details'}
              {selectedEvent?.type === 'reminder' && 'Reminder details'}
            </DialogDescription>
          </DialogHeader>
          
          {selectedEvent && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <Badge className={getStatusColor(selectedEvent.status)}>
                  {selectedEvent.status.charAt(0).toUpperCase() + selectedEvent.status.slice(1)}
                </Badge>
                {selectedEvent.type !== 'gig' && (
                  <div className="flex space-x-2">
                    {selectedEvent.type === 'reminder' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => toggleReminderComplete(selectedEvent)}
                      >
                        {((selectedEvent.resource as CalendarReminder & { metadata?: { completed?: boolean } }).metadata?.completed) ? 'Mark Incomplete' : 'Mark Complete'}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => deleteItem(selectedEvent)}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>

              {selectedEvent.type === 'gig' && (() => {
                // resource is the raw calendar_events row — gig details live
                // in metadata jsonb (written by the gig→calendar trigger).
                const meta = ((selectedEvent.resource as { metadata?: Record<string, unknown> | null }).metadata ?? {}) as {
                  location?: string; hourly_rate?: number; required_workers?: number; workers_needed?: number;
                  description?: string; gig_id?: string;
                };
                return (
                <div className="space-y-3">
                  <div className="flex items-center text-sm">
                    <Clock className="h-4 w-4 mr-2 text-muted-foreground/70" />
                    <div>
                      <div>{format(selectedEvent.start, 'MMM d, yyyy h:mm a')}</div>
                      <div className="text-muted-foreground">to {format(selectedEvent.end, 'MMM d, yyyy h:mm a')}</div>
                    </div>
                  </div>

                  {meta.location && (
                    <div className="flex items-center text-sm">
                      <MapPin className="h-4 w-4 mr-2 text-muted-foreground/70" />
                      <span>{meta.location}</span>
                    </div>
                  )}

                  {meta.hourly_rate != null && (
                    <div className="flex items-center text-sm">
                      <DollarSign className="h-4 w-4 mr-2 text-muted-foreground/70" />
                      <span>${meta.hourly_rate}/hour</span>
                    </div>
                  )}

                  {(meta.required_workers ?? meta.workers_needed) != null && (
                    <div className="flex items-center text-sm">
                      <Users className="h-4 w-4 mr-2 text-muted-foreground/70" />
                      <span>{meta.required_workers ?? meta.workers_needed} worker{(meta.required_workers ?? meta.workers_needed) !== 1 ? 's' : ''} needed</span>
                    </div>
                  )}

                  {meta.description && (
                    <div>
                      <h4 className="font-medium mb-2">Description</h4>
                      <p className="text-sm text-foreground/80 bg-muted/50 p-3 rounded-lg">
                        {meta.description}
                      </p>
                    </div>
                  )}
                </div>
                );
              })()}

              {selectedEvent.type === 'note' && (
                <div className="space-y-3">
                  <div className="flex items-center text-sm">
                    <CalendarIcon className="h-4 w-4 mr-2 text-muted-foreground/70" />
                    <span>{format(new Date((selectedEvent.resource as CalendarNote).date), 'MMM d, yyyy')}</span>
                  </div>
                  
                  {(selectedEvent.resource as CalendarNote).content && (
                    <div>
                      <h4 className="font-medium mb-2">Content</h4>
                      <p className="text-sm text-foreground/80 bg-muted/50 p-3 rounded-lg">
                        {(selectedEvent.resource as CalendarNote).content}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedEvent.type === 'reminder' && (
                <div className="space-y-3">
                  <div className="flex items-center text-sm">
                    <Clock className="h-4 w-4 mr-2 text-muted-foreground/70" />
                    <span>{format(new Date(`${(selectedEvent.resource as CalendarReminder).date}T${(selectedEvent.resource as CalendarReminder).time}`), 'MMM d, yyyy h:mm a')}</span>
                  </div>
                  
                  <div className="flex items-center text-sm">
                    <Bell className="h-4 w-4 mr-2 text-muted-foreground/70" />
                    <span>Priority: {(selectedEvent.resource as CalendarReminder).priority}</span>
                  </div>
                  
                  {(selectedEvent.resource as CalendarReminder).description && (
                    <div>
                      <h4 className="font-medium mb-2">Description</h4>
                      <p className="text-sm text-foreground/80 bg-muted/50 p-3 rounded-lg">
                        {(selectedEvent.resource as CalendarReminder).description}
                      </p>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end space-x-2">
                <Button
                  variant="outline"
                  onClick={() => setShowEventDialog(false)}
                >
                  Close
                </Button>
                {selectedEvent.type === 'gig' && (
                  <Button
                    onClick={() => {
                      // calendar_events.id ≠ gig id — the real gig id lives in metadata.
                      const gigId = ((selectedEvent.resource as { metadata?: { gig_id?: string } | null }).metadata?.gig_id) ?? selectedEvent.id;
                      navigate(`/gigs/${gigId}`);
                      setShowEventDialog(false);
                    }}
                  >
                    View Details
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Add Note/Reminder Dialog */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="flex items-center space-x-2">
              <Plus className="h-5 w-5" />
              <span>Add to Calendar</span>
            </DialogTitle>
            <DialogDescription>
              Add a note or reminder for {selectedDate && format(selectedDate, 'MMM d, yyyy')}
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4">
            <div>
              <Label>Type</Label>
              <Select value={addType} onValueChange={(value: 'note' | 'reminder') => setAddType(value)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="note">📝 Note</SelectItem>
                  <SelectItem value="reminder">🔔 Reminder</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="title">Title</Label>
              <Input
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={addType === 'note' ? 'Note title...' : 'Reminder title...'}
              />
            </div>

            <div>
              <Label htmlFor="content">
                {addType === 'note' ? 'Content' : 'Description'}
              </Label>
              <Textarea
                id="content"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={addType === 'note' ? 'Note content...' : 'Reminder description...'}
                rows={3}
              />
            </div>

            {addType === 'reminder' && (
              <>
                <div>
                  <Label htmlFor="time">Time</Label>
                  <Input
                    id="time"
                    type="time"
                    value={reminderTime}
                    onChange={(e) => setReminderTime(e.target.value)}
                  />
                </div>

                <div>
                  <Label>Priority</Label>
                  <Select value={reminderPriority} onValueChange={(value: 'low' | 'medium' | 'high') => setReminderPriority(value)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}

            {addType === 'note' && (
              <div>
                <Label>Color</Label>
                <div className="flex space-x-2 mt-2">
                  {['#3B82F6', '#10B981', '#8B5CF6', '#F59E0B', '#EF4444', '#6B7280'].map((color) => (
                    <button
                      key={color}
                      className={`w-8 h-8 rounded-full border-2 ${noteColor === color ? 'border-border' : 'border-input'}`}
                      style={{ backgroundColor: color }}
                      onClick={() => setNoteColor(color)}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button onClick={addType === 'note' ? addNote : addReminder}>
              <Save className="h-4 w-4 mr-2" />
              Add {addType === 'note' ? 'Note' : 'Reminder'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
};

export default CalendarView;