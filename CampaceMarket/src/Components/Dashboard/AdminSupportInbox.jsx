import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, Clock3, Download, Inbox, MessageSquare, Paperclip, Pencil, Search, Send, Trash2, X } from 'lucide-react';
import { apiFetch, apiGet, getStoredAccessToken } from '../../api/apiClient';
import { API_BASE_URL } from '../../config';
import { getErrorMessage } from '../../utils/notify';

const ticketStatuses = ['Open', 'In Progress', 'Waiting for User', 'Resolved', 'Closed'];
const ticketStatusStyles = {
  Open: 'bg-amber-100 text-amber-800',
  'In Progress': 'bg-sky-100 text-sky-800',
  'Waiting for User': 'bg-violet-100 text-violet-800',
  Resolved: 'bg-emerald-100 text-emerald-800',
  Closed: 'bg-slate-200 text-slate-700',
};
const ticketTabStyles = {
  All: 'border-slate-900 bg-slate-900 text-white',
  Open: 'border-amber-200 bg-amber-50 text-amber-800',
  'In Progress': 'border-sky-200 bg-sky-50 text-sky-800',
  'Waiting for User': 'border-violet-200 bg-violet-50 text-violet-800',
  Resolved: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  Closed: 'border-slate-200 bg-slate-100 text-slate-700',
};
const ignoreSeenCount = () => {};
const priorityStatusRank = {
  Open: 0,
  'In Progress': 1,
  'Waiting for User': 2,
  Resolved: 3,
  Closed: 4,
};
const formatRequestError = (requestError) => {
  const message = getErrorMessage(requestError);
  const detail = typeof message === 'string' ? message : requestError?.message || 'Request failed.';
  return requestError?.status ? `HTTP ${requestError.status}: ${detail}` : detail;
};
const formatRelativeTime = (value) => {
  const timestamp = new Date(value || '').getTime();
  if (!Number.isFinite(timestamp)) return 'Recently';

  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const absoluteSeconds = Math.abs(seconds);
  const relativeTime = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (absoluteSeconds < 60) return 'Just now';
  if (absoluteSeconds < 3600) return relativeTime.format(Math.round(seconds / 60), 'minute');
  if (absoluteSeconds < 86400) return relativeTime.format(Math.round(seconds / 3600), 'hour');
  if (absoluteSeconds < 604800) return relativeTime.format(Math.round(seconds / 86400), 'day');
  return new Date(timestamp).toLocaleDateString();
};
const getInitials = (name) => String(name || 'Student')
  .trim()
  .split(/\s+/)
  .filter(Boolean)
  .slice(0, 2)
  .map((part) => part[0].toUpperCase())
  .join('') || 'ST';

function AdminSupportInbox({ onItemsSeen = ignoreSeenCount }) {
  const token = getStoredAccessToken();
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [tickets, setTickets] = useState([]);
  const [availableCategories, setAvailableCategories] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [selectedId, setSelectedId] = useState(() => {
    const value = new URLSearchParams(window.location.search).get('ticket');
    return /^\d+$/.test(value || '') ? Number(value) : null;
  });
  const [detail, setDetail] = useState(null);
  const [canned, setCanned] = useState([]);
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState(null);
  const [internal, setInternal] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState(null);
  const [messageDraft, setMessageDraft] = useState('');
  const [messageActionBusy, setMessageActionBusy] = useState(false);
  const [statusFilter, setStatusFilter] = useState('All');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('priority');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadTickets = useCallback(async () => {
    try {
      const query = new URLSearchParams();
      if (categoryFilter !== 'All') query.set('category', categoryFilter);
      if (overdueOnly) query.set('overdue', 'true');
      const [ticketResult, cannedResult, notificationResult] = await Promise.all([
        apiGet(`/support/tickets${query.size ? `?${query.toString()}` : ''}`, { headers }),
        apiGet('/support/canned-responses', { headers }),
        apiGet('/support/notifications', { headers }),
      ]);
      const ticketItems = Array.isArray(ticketResult?.items) ? ticketResult.items : [];
      setTickets(ticketItems);
      setAvailableCategories((current) => Array.from(new Set([
        ...current,
        ...ticketItems.map((ticket) => ticket.category).filter(Boolean),
      ])));
      setCanned(Array.isArray(cannedResult) ? cannedResult : []);
      setNotifications(notificationResult?.items || []);
      setError('');
    } catch (requestError) {
      setError(formatRequestError(requestError));
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, headers, overdueOnly]);

  const visibleTickets = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matchingTickets = tickets.filter((ticket) => {
      if (statusFilter !== 'All' && ticket.status !== statusFilter) return false;
      if (!query) return true;
      return [
        ticket.ticket_number,
        ticket.subject,
        ticket.name,
        ticket.user_id,
        ticket.email,
        ticket.category,
      ].some((value) => String(value || '').toLowerCase().includes(query));
    });

    return matchingTickets.sort((first, second) => {
      const firstUpdatedAt = new Date(first.updated_at || first.created_at || '').getTime() || 0;
      const secondUpdatedAt = new Date(second.updated_at || second.created_at || '').getTime() || 0;
      if (sortBy === 'newest') return secondUpdatedAt - firstUpdatedAt;
      if (sortBy === 'oldest') return firstUpdatedAt - secondUpdatedAt;
      return Number(Boolean(second.overdue)) - Number(Boolean(first.overdue))
        || (priorityStatusRank[first.status] ?? 5) - (priorityStatusRank[second.status] ?? 5)
        || secondUpdatedAt - firstUpdatedAt;
    });
  }, [search, sortBy, statusFilter, tickets]);

  const statusCounts = useMemo(() => tickets.reduce((counts, ticket) => {
    counts[ticket.status] = (counts[ticket.status] || 0) + 1;
    return counts;
  }, {}), [tickets]);

  const unreadNotificationCount = notifications.filter((notification) => !notification.is_read).length;

  useEffect(() => {
    void Promise.resolve().then(loadTickets);
  }, [loadTickets]);

  useEffect(() => {
    if (!selectedId) {
      return;
    }
    const controller = new AbortController();
    void Promise.resolve()
      .then(() => {
        setDetailLoading(true);
        return apiGet(`/support/tickets/${selectedId}`, { headers, signal: controller.signal });
      })
      .then(async (ticket) => {
        await apiFetch(`/api/admin/support/${ticket.id}/seen`, { method: 'POST', headers });
        setDetail({ ...ticket, is_unseen: false });
        setTickets((current) => current.map((item) => (
          item.id === ticket.id ? { ...item, is_unseen: false } : item
        )));
        setNotifications((current) => current.map((item) => (
          item.reference_type === 'support'
          && String(item.reference_id) === String(ticket.id)
            ? { ...item, is_read: true }
            : item
        )));
        onItemsSeen('unseenSupport', ticket.is_unseen ? 1 : 0);
      })
      .catch((requestError) => {
        if (requestError.name !== 'AbortError') setError(formatRequestError(requestError));
      })
      .finally(() => setDetailLoading(false));
    return () => controller.abort();
  }, [headers, onItemsSeen, selectedId]);

  const selectTicket = (ticketId) => {
    setSelectedId(ticketId);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'support');
    url.searchParams.set('ticket', String(ticketId));
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
  };

  const openAdminNotification = async (notification) => {
    try {
      await apiFetch(`/support/notifications/${notification.id}/read`, { method: 'POST', headers });
      setNotifications((current) => current.map((item) => item.id === notification.id ? { ...item, is_read: true } : item));
      setNotificationsOpen(false);
      if (!notification.is_read) onItemsSeen('unreadNotifications', 1);
      if (notification.reference_type === 'support') {
        selectTicket(Number(notification.reference_id));
      } else if (notification.action_url) {
        window.location.assign(notification.action_url);
      }
    } catch (requestError) {
      setError(formatRequestError(requestError));
    }
  };

  const markAllTicketsSeen = async () => {
    const unseenCount = tickets.filter((ticket) => ticket.is_unseen).length;
    try {
      await apiFetch('/api/admin/support/seen-all', { method: 'POST', headers });
      setTickets((current) => current.map((ticket) => ({ ...ticket, is_unseen: false })));
      onItemsSeen('unseenSupport', unseenCount);
      await loadTickets();
    } catch (requestError) {
      setError(formatRequestError(requestError));
    }
  };

  const markAllNotificationsSeen = async () => {
    const unreadCount = notifications.filter((notification) => !notification.is_read).length;
    try {
      await apiFetch('/support/notifications/read-all', { method: 'POST', headers });
      setNotifications((current) => current.map((notification) => ({ ...notification, is_read: true })));
      onItemsSeen('unreadNotifications', unreadCount);
    } catch (requestError) {
      setError(formatRequestError(requestError));
    }
  };

  const submitMessage = async (event) => {
    event.preventDefault();
    if (!detail || !draft.trim()) return;
    if (attachment && (
      !new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']).has(attachment.type)
      || attachment.size > 5 * 1024 * 1024
    )) {
      setError('Choose a JPG, PNG, WebP, or PDF file no larger than 5 MB.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const body = attachment ? new FormData() : JSON.stringify({
        body: draft.trim(),
        is_internal: internal,
        revision: detail.revision,
      });
      if (attachment) {
        body.append('body', draft.trim());
        body.append('is_internal', String(internal));
        body.append('revision', String(detail.revision));
        body.append('attachment', attachment);
      }
      await apiFetch(`/support/tickets/${detail.id}/messages`, {
        method: 'POST',
        headers,
        body,
      });
      setDraft('');
      setAttachment(null);
      const updated = await apiGet(`/support/tickets/${detail.id}`, { headers });
      setDetail(updated);
      await loadTickets();
    } catch (requestError) {
      setError(formatRequestError(requestError));
    } finally {
      setBusy(false);
    }
  };

  const editMessage = async (message) => {
    const body = messageDraft.trim();
    if (!detail || !body) return;
    setMessageActionBusy(true);
    setError('');
    try {
      await apiFetch(`/support/tickets/${detail.id}/messages/${message.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ body }),
      });
      setDetail(await apiGet(`/support/tickets/${detail.id}`, { headers }));
      setEditingMessageId(null);
      setMessageDraft('');
    } catch (requestError) {
      setError(formatRequestError(requestError));
    } finally {
      setMessageActionBusy(false);
    }
  };

  const deleteMessage = async (message) => {
    if (!detail || !window.confirm('Delete this message?')) return;
    setMessageActionBusy(true);
    setError('');
    try {
      await apiFetch(`/support/tickets/${detail.id}/messages/${message.id}`, {
        method: 'DELETE',
        headers,
      });
      setDetail(await apiGet(`/support/tickets/${detail.id}`, { headers }));
      if (editingMessageId === message.id) {
        setEditingMessageId(null);
        setMessageDraft('');
      }
    } catch (requestError) {
      setError(formatRequestError(requestError));
    } finally {
      setMessageActionBusy(false);
    }
  };

  const updateStatus = async (status) => {
    if (!detail) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/support/tickets/${detail.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ status }),
      });
      setDetail(await apiGet(`/support/tickets/${detail.id}`, { headers }));
      await loadTickets();
    } catch (requestError) {
      setError(formatRequestError(requestError));
    } finally {
      setBusy(false);
    }
  };

  const insertCannedResponse = (template) => {
    const values = {
      student_name: detail?.name || 'Student',
      ticket_id: detail?.ticket_number || '',
    };
    setDraft(template.body.replace(/\{(student_name|ticket_id)\}/g, (placeholder, key) => values[key]));
    setInternal(false);
  };

  const downloadAttachment = async (url, fileName) => {
    try {
      const response = await fetch(`${API_BASE_URL}${url}`, { headers });
      if (!response.ok) throw new Error('Unable to download this attachment.');
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(objectUrl);
    } catch (requestError) {
      setError(formatRequestError(requestError));
    }
  };

  const categories = useMemo(
    () => ['All', ...availableCategories.slice().sort((first, second) => first.localeCompare(second))],
    [availableCategories],
  );

  return (
    <section className="flex min-h-[calc(100vh-12rem)] flex-col gap-4 text-slate-900" aria-label="Admin support inbox">
      <header className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <MessageSquare size={19} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-xl font-black tracking-tight">Support inbox</h2>
              <p className="mt-0.5 text-sm text-slate-500">A clear view of every student conversation.</p>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={markAllTicketsSeen}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
          >
            Mark tickets seen
          </button>
          <div className="relative">
            <button
              type="button"
              aria-expanded={notificationsOpen}
              aria-controls="support-queue-alerts"
              onClick={() => setNotificationsOpen((open) => !open)}
              className="inline-flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-sm font-bold text-sky-800 transition hover:bg-sky-100"
            >
              <Bell size={16} aria-hidden="true" />
              Queue Alerts
              <span className="rounded-full bg-sky-700 px-2 py-0.5 text-xs font-black text-white">{unreadNotificationCount}</span>
            </button>
            {notificationsOpen && (
              <div id="support-queue-alerts" role="dialog" aria-label="Queue alerts" className="absolute right-0 top-full z-30 mt-2 w-[min(90vw,24rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                  <div>
                    <h3 className="text-sm font-black text-slate-900">Queue alerts</h3>
                    <p className="text-xs text-slate-500">{unreadNotificationCount} unread</p>
                  </div>
                  <button
                    type="button"
                    onClick={markAllNotificationsSeen}
                    disabled={unreadNotificationCount === 0}
                    className="rounded-lg px-2.5 py-1.5 text-xs font-bold text-sky-700 hover:bg-sky-50 disabled:cursor-not-allowed disabled:text-slate-400"
                  >
                    Mark all as seen
                  </button>
                </div>
                <div className="max-h-72 overflow-y-auto p-2">
                  {notifications.length === 0 ? (
                    <p className="px-3 py-6 text-center text-sm text-slate-500">You’re all caught up.</p>
                  ) : notifications.slice(0, 8).map((notification) => (
                    <button
                      key={notification.id}
                      type="button"
                      onClick={() => openAdminNotification(notification)}
                      className="flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-slate-50"
                    >
                      <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${notification.is_read ? 'bg-slate-200' : 'bg-sky-600'}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold text-slate-900">{notification.title}</span>
                        <span className="mt-0.5 block line-clamp-2 text-xs leading-5 text-slate-600">{notification.message}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-400">{formatRelativeTime(notification.created_at)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p>}

      <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:grid-cols-2 xl:grid-cols-[minmax(240px,1.6fr)_minmax(170px,0.8fr)_minmax(190px,0.9fr)_auto]">
        <label className="relative block min-w-0">
          <span className="sr-only">Search tickets</span>
          <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            aria-label="Search tickets"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search ticket, subject, student..."
            className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-3 text-sm outline-none transition placeholder:text-slate-400 focus:border-sky-400 focus:bg-white focus:ring-4 focus:ring-sky-100"
          />
        </label>
        <label className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-500">
          <span className="shrink-0">Category:</span>
          <select
            aria-label="Category"
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
            className="h-11 min-w-0 flex-1 bg-transparent text-sm font-semibold text-slate-800 outline-none"
          >
            {categories.map((category) => <option key={category}>{category}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-500">
          <span className="shrink-0">Priority / Sort:</span>
          <select
            aria-label="Priority and sort"
            value={sortBy}
            onChange={(event) => setSortBy(event.target.value)}
            className="h-11 min-w-0 flex-1 bg-transparent text-sm font-semibold text-slate-800 outline-none"
          >
            <option value="priority">Priority (overdue first)</option>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
        </label>
        <button
          type="button"
          aria-pressed={overdueOnly}
          onClick={() => setOverdueOnly((current) => !current)}
          className={`inline-flex h-11 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-bold transition ${overdueOnly ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
        >
          <Clock3 size={16} aria-hidden="true" />
          Overdue only
        </button>
      </div>

      <nav aria-label="Filter tickets by status" className="flex gap-2 overflow-x-auto pb-1">
        {['All', ...ticketStatuses].map((status) => {
          const active = statusFilter === status;
          const count = status === 'All' ? tickets.length : statusCounts[status] || 0;
          return (
            <button
              key={status}
              type="button"
              aria-pressed={active}
              onClick={() => setStatusFilter(status)}
              className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-bold transition ${active ? ticketTabStyles[status] : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'}`}
            >
              {status}
              <span className={`rounded-full px-2 py-0.5 text-xs font-black ${active && status === 'All' ? 'bg-white/15 text-white' : active ? 'bg-white text-current' : 'bg-slate-100 text-slate-600'}`}>
                {count}
              </span>
            </button>
          );
        })}
      </nav>

      <div className="grid min-h-[560px] flex-1 grid-cols-1 gap-4 overflow-hidden lg:min-h-0 lg:grid-cols-12">
        <aside className="flex min-h-[240px] min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-4">
          <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3.5">
            <div>
              <h3 className="text-sm font-black text-slate-900">Ticket queue</h3>
              <p className="mt-0.5 text-xs text-slate-500">{visibleTickets.length} matching tickets</p>
            </div>
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">{tickets.filter((ticket) => ticket.is_unseen).length} new</span>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {loading ? (
              [1, 2, 3, 4].map((row) => <div key={row} className="h-28 animate-pulse rounded-xl bg-slate-100" />)
            ) : visibleTickets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center">
                <Inbox size={24} aria-hidden="true" className="mx-auto text-slate-300" />
                <p className="mt-3 text-sm font-bold text-slate-700">No tickets found</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">Try another search or adjust your filters.</p>
              </div>
            ) : visibleTickets.map((ticket) => {
              const selected = selectedId === ticket.id;
              const preview = ticket.message_preview || ticket.last_message_preview || ticket.category || 'Student support request';
              return (
                <button
                  key={ticket.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => selectTicket(ticket.id)}
                  className={`w-full rounded-xl border p-3.5 text-left transition ${selected ? 'border-sky-300 bg-sky-50 ring-2 ring-sky-100' : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      {ticket.is_unseen && <span className="h-2 w-2 shrink-0 rounded-full bg-sky-600" aria-label="Unseen" />}
                      <span className={`truncate font-mono text-xs ${ticket.is_unseen ? 'font-black text-slate-950' : 'font-bold text-slate-600'}`}>{ticket.ticket_number}</span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-black ${ticketStatusStyles[ticket.status] || 'bg-slate-100 text-slate-700'}`}>{ticket.status}</span>
                  </span>
                  <span className="mt-2 block truncate text-sm font-black text-slate-900">{ticket.subject}</span>
                  <span className="mt-2 flex min-w-0 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-black text-slate-600">{getInitials(ticket.name)}</span>
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-700">{ticket.name || 'Student'} <span className="font-normal text-slate-400">· {ticket.user_id || 'ID unavailable'}</span></span>
                    <time className="shrink-0 text-[10px] text-slate-400">{formatRelativeTime(ticket.updated_at || ticket.created_at)}</time>
                  </span>
                  <span className="mt-2 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-slate-500">{preview}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${ticket.overdue ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      {ticket.overdue ? 'Overdue' : 'SLA on track'}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <article className="flex min-h-[500px] min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-8">
          {detailLoading ? (
            <div className="flex-1 space-y-4 p-6">
              <div className="h-10 w-1/3 animate-pulse rounded-xl bg-slate-100" />
              <div className="h-24 w-2/3 animate-pulse rounded-2xl bg-slate-100" />
              <div className="ml-auto h-24 w-1/2 animate-pulse rounded-2xl bg-slate-100" />
            </div>
          ) : !detail || detail.id !== selectedId ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-50 text-sky-600">
                <Inbox size={30} aria-hidden="true" />
              </span>
              <h3 className="mt-5 text-lg font-black text-slate-900">Your conversation workspace</h3>
              <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">Select a ticket from the queue to view details and reply.</p>
            </div>
          ) : (
            <>
              <header className="flex shrink-0 flex-col gap-4 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sky-100 text-sm font-black text-sky-800">{getInitials(detail.name)}</span>
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-bold text-slate-500">{detail.ticket_number} <span className="px-1 text-slate-300">·</span> {detail.category}</p>
                    <h3 className="mt-1 truncate text-lg font-black tracking-tight text-slate-950">{detail.subject}</h3>
                    <p className="mt-1 truncate text-xs text-slate-500">{detail.name || 'Student'} <span className="px-1 text-slate-300">·</span> Student ID <span className="font-semibold text-slate-700">{detail.user_id || 'Unavailable'}</span> <span className="px-1 text-slate-300">·</span> {detail.email}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {detail.overdue && <span className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700">Overdue</span>}
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-500">
                    Status
                    <select aria-label="Status" value={detail.status} onChange={(event) => updateStatus(event.target.value)} disabled={busy} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-800 outline-none focus:border-sky-400 focus:ring-4 focus:ring-sky-100 disabled:opacity-50">
                      {ticketStatuses.map((status) => <option key={status}>{status}</option>)}
                    </select>
                  </label>
                </div>
              </header>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/70 px-4 py-5 sm:px-6">
                {(detail.messages || []).length === 0 ? (
                  <p className="py-12 text-center text-sm text-slate-500">No messages in this ticket yet.</p>
                ) : (detail.messages || []).map((message) => {
                  const isStudent = message.sender_type === 'student' && !message.is_internal;
                  return (
                    <div key={message.id} className={`flex ${isStudent ? 'justify-start' : 'justify-end'}`}>
                      <div className={`w-fit max-w-[88%] rounded-2xl border px-4 py-3 shadow-sm ${message.is_internal ? 'border-amber-200 bg-amber-50 text-amber-950' : isStudent ? 'border-slate-200 bg-white text-slate-800' : 'border-sky-200 bg-sky-50 text-sky-950'}`}>
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                          <p className="text-[11px] font-black">
                            {message.is_internal ? 'Internal note · admins only' : isStudent ? detail.name || 'Student' : 'UniXchange Support'}
                          </p>
                          {message.is_internal && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-amber-800">Admins only</span>}
                        </div>
                        {editingMessageId === message.id ? (
                          <div className="mt-2 space-y-2">
                            <textarea aria-label={`Edit message ${message.id}`} maxLength={5000} rows={3} value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 outline-none focus:border-sky-400" />
                            <div className="flex gap-2">
                              <button type="button" aria-label={`Save edit ${message.id}`} disabled={messageActionBusy || !messageDraft.trim()} onClick={() => editMessage(message)} className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">Save</button>
                              <button type="button" aria-label={`Cancel edit ${message.id}`} disabled={messageActionBusy} onClick={() => { setEditingMessageId(null); setMessageDraft(''); }} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold disabled:opacity-50">Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">{message.body}</p>
                        )}
                        {message.attachment_url && (
                          <button type="button" onClick={() => downloadAttachment(message.attachment_url, `${detail.ticket_number}-attachment`)} className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 hover:text-sky-900">
                            <Download size={13} aria-hidden="true" /> Download attachment
                          </button>
                        )}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2">
                          <p className="text-[10px] text-slate-500">
                            {message.created_at ? new Date(message.created_at).toLocaleString() : ''}
                            {message.is_edited && <span className="ml-1 italic">(edited)</span>}
                          </p>
                          {(message.can_edit || message.can_delete) && editingMessageId !== message.id && (
                            <div className="flex gap-2">
                              {message.can_edit && <button type="button" aria-label={`Edit message ${message.id}`} disabled={messageActionBusy} onClick={() => { setEditingMessageId(message.id); setMessageDraft(message.body); }} className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500 hover:text-sky-700 disabled:opacity-50"><Pencil size={12} aria-hidden="true" /> Edit</button>}
                              {message.can_delete && <button type="button" aria-label={`Delete message ${message.id}`} disabled={messageActionBusy} onClick={() => deleteMessage(message)} className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500 hover:text-rose-700 disabled:opacity-50"><Trash2 size={12} aria-hidden="true" /> Delete</button>}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <form onSubmit={submitMessage} className={`shrink-0 border-t p-4 sm:p-5 ${internal ? 'border-amber-200 bg-amber-50/70' : 'border-slate-200 bg-white'}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className={`text-sm font-black ${internal ? 'text-amber-900' : 'text-slate-900'}`}>{internal ? 'Private internal note' : 'Reply to student'}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{internal ? 'Only administrators can see this note.' : 'Your reply will be sent to the student.'}</p>
                  </div>
                  <label className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs font-bold ${internal ? 'border-amber-300 bg-amber-100 text-amber-900' : 'border-slate-200 bg-white text-slate-600'}`}>
                    <input type="checkbox" checked={internal} onChange={(event) => setInternal(event.target.checked)} className="accent-amber-700" />
                    Internal note
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {canned.length > 0 && (
                    <select aria-label="Canned response" defaultValue="" onChange={(event) => {
                      const template = canned.find((item) => String(item.id) === event.target.value);
                      if (template) insertCannedResponse(template);
                    }} className="h-9 max-w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700">
                      <option value="">Insert canned response…</option>
                      {canned.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
                    </select>
                  )}
                  {attachment && (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-600">
                      <Paperclip size={13} aria-hidden="true" />
                      <span className="max-w-40 truncate">{attachment.name}</span>
                      <button type="button" aria-label="Remove attachment" onClick={() => setAttachment(null)} className="rounded p-0.5 hover:bg-slate-200"><X size={12} aria-hidden="true" /></button>
                    </span>
                  )}
                </div>
                <div className="mt-3 flex items-end gap-2">
                  <textarea
                    aria-label={internal ? 'Internal note reply' : 'Reply to student'}
                    required
                    maxLength={5000}
                    rows={3}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={internal ? 'Write a private note for the team…' : 'Write a helpful reply…'}
                    className="min-h-20 min-w-0 flex-1 resize-y rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm outline-none transition placeholder:text-slate-400 focus:border-sky-400 focus:bg-white focus:ring-4 focus:ring-sky-100"
                  />
                  <label className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50" title="Attach file">
                    <Paperclip size={17} aria-hidden="true" />
                    <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => setAttachment(event.target.files?.[0] || null)} className="sr-only" aria-label="Optional reply attachment" />
                  </label>
                  <button type="submit" disabled={busy || !draft.trim()} className={`inline-flex h-11 shrink-0 items-center gap-2 rounded-xl px-4 text-sm font-bold text-white transition disabled:cursor-not-allowed disabled:opacity-50 ${internal ? 'bg-amber-700 hover:bg-amber-800' : 'bg-sky-700 hover:bg-sky-800'}`}>
                    <Send size={15} aria-hidden="true" />
                    <span className="hidden sm:inline">{busy ? 'Saving…' : internal ? 'Save internal note' : 'Send public reply'}</span>
                  </button>
                </div>
                <p className="mt-2 text-[10px] text-slate-400">JPG, PNG, WebP or PDF up to 5 MB</p>
              </form>
            </>
          )}
        </article>
      </div>
    </section>
  );
}

export default AdminSupportInbox;
