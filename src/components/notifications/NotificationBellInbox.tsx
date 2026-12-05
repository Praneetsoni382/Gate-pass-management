import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCheck,
  ChevronRight,
  Laptop,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  AppNotification,
  NotificationDevice,
  NotificationPreferences,
} from '../../types';
import { formatIST } from '../../utils/date';
import { pushService } from '../../services/pushService';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface NotificationBellInboxProps {
  notifications: AppNotification[];
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onNavigateUrl: (safeUrl: string, item?: AppNotification) => void;
  pushPermission: NotificationPermission | 'unsupported';
  pushStatusMessage: string | null;
  pushBusy?: boolean;
  onRequestEnablePush: () => Promise<void>;
  variant?: 'dark' | 'light';
}

export const NotificationBellInbox: React.FC<NotificationBellInboxProps> = ({
  notifications,
  onMarkRead,
  onMarkAllRead,
  onNavigateUrl,
  pushPermission,
  pushStatusMessage,
  pushBusy = false,
  onRequestEnablePush,
  variant = 'dark',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'INBOX' | 'SETTINGS'>('INBOX');
  const [devices, setDevices] = useState<NotificationDevice[]>([]);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [testPushMsg, setTestPushMsg] = useState<string | null>(null);
  const [sendingTest, setSendingTest] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prefDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPrefsRef = useRef<{ pushEnabled?: boolean; inAppEnabled?: boolean } | null>(null);
  const isMountedRef = useRef(true);

  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (prefDebounceTimerRef.current !== null) {
        clearTimeout(prefDebounceTimerRef.current);
        prefDebounceTimerRef.current = null;
      }
      if (pendingPrefsRef.current) {
        const pending = pendingPrefsRef.current;
        pendingPrefsRef.current = null;
        void pushService.updateMyPreferences(pending).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen]);

  const loadSettingsData = async () => {
    setLoadingSettings(true);
    setSettingsError(null);
    try {
      const [devList, userPrefs] = await Promise.all([
        pushService.getMyDevices(),
        pushService.getMyPreferences(),
      ]);
      if (isMountedRef.current) {
        setDevices(devList);
        setPrefs(userPrefs);
      }
    } catch (err: unknown) {
      if (isMountedRef.current) {
        setSettingsError(
          formatUserErrorMessage(err, 'Unable to load notification settings right now.')
        );
      }
    } finally {
      if (isMountedRef.current) {
        setLoadingSettings(false);
      }
    }
  };

  useEffect(() => {
    if (isOpen && activeTab === 'SETTINGS') {
      void loadSettingsData();
    }
  }, [isOpen, activeTab]);

  const handleTogglePref = (
    key: 'pushEnabled' | 'inAppEnabled',
    nextVal: boolean
  ) => {
    setSettingsError(null);
    setPrefs((prev) =>
      prev
        ? { ...prev, [key]: nextVal, updatedAt: Date.now() }
        : prev
    );

    pendingPrefsRef.current = {
      ...(pendingPrefsRef.current || {}),
      [key]: nextVal,
    };

    if (prefDebounceTimerRef.current !== null) {
      clearTimeout(prefDebounceTimerRef.current);
    }

    prefDebounceTimerRef.current = setTimeout(() => {
      prefDebounceTimerRef.current = null;
      const payload = pendingPrefsRef.current;
      pendingPrefsRef.current = null;
      if (!payload) return;

      void pushService
        .updateMyPreferences(payload)
        .then((updated) => {
          if (isMountedRef.current && updated && !pendingPrefsRef.current) {
            setPrefs(updated);
          }
        })
        .catch((err: unknown) => {
          if (isMountedRef.current) {
            setSettingsError(
              formatUserErrorMessage(err, 'Unable to update notification preferences.')
            );
          }
        });
    }, 2200);
  };

  const handleSendTest = async () => {
    setSendingTest(true);
    setTestPushMsg(null);
    setSettingsError(null);
    try {
      const res = await pushService.sendSelfTestPush();
      if (res.ok && res.sentCount > 0) {
        setTestPushMsg(`Test push delivered to ${res.sentCount} active browser device(s).`);
      } else {
        setTestPushMsg(
          res.message ||
            'No active browser token found yet. Click Enable Notifications first.'
        );
      }
    } catch (err: unknown) {
      setSettingsError(
        formatUserErrorMessage(err, 'Could not send test notification right now.')
      );
    } finally {
      setSendingTest(false);
    }
  };

  const handleRemoveDevice = async (deviceId: string) => {
    setSettingsError(null);
    try {
      const removed = await pushService.removeDevice(deviceId);
      if (removed) {
        setDevices((prev) =>
          prev.map((d) =>
            d.deviceId === deviceId
              ? { ...d, isActive: false, deactivatedReason: 'USER_LOGOUT_OR_REMOVED' }
              : d
          )
        );
      }
    } catch (err: unknown) {
      setSettingsError(
        formatUserErrorMessage(err, 'Unable to deactivate this browser device.')
      );
    }
  };

  return (
    <div ref={panelRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-label="Notifications"
        title="Notifications"
        className={`relative min-w-[42px] min-h-[42px] inline-flex items-center justify-center rounded-xl transition-colors border ${
          variant === 'light'
            ? 'bg-slate-50 hover:bg-slate-100 border-slate-300 text-[#0b235a]'
            : 'bg-white/10 hover:bg-white/20 border-white/15 text-white'
        }`}
      >
        <Bell className="w-4 h-4 sm:w-5 sm:h-5" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black flex items-center justify-center shadow-sm tabular-nums">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:right-0 top-16 sm:top-full sm:mt-2 sm:w-[390px] max-w-[calc(100vw-24px)] bg-white text-slate-900 rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden">
          {/* Header */}
          <div className="bg-[#0b235a] text-white px-4 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-yellow-400" />
              <span className="font-extrabold text-sm">Notifications</span>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-yellow-400 text-slate-950 text-[10px] font-black tabular-nums">
                  {unreadCount} new
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setActiveTab((prev) => (prev === 'INBOX' ? 'SETTINGS' : 'INBOX'))
                }
                title="Notification settings"
                className={`p-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'SETTINGS'
                    ? 'bg-white text-[#0b235a]'
                    : 'text-blue-100 hover:bg-white/15'
                }`}
              >
                <Settings className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close notifications"
                className="p-1.5 rounded-lg text-blue-100 hover:bg-white/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Tabs */}
          {activeTab === 'INBOX' ? (
            <>
              <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-600">
                  {notifications.length === 0
                    ? 'No notifications yet'
                    : `${notifications.length} recent update(s)`}
                </span>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={onMarkAllRead}
                    className="inline-flex items-center gap-1 font-bold text-[#1768eb] hover:text-[#0b235a]"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>Mark all read</span>
                  </button>
                )}
              </div>

              <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100">
                {notifications.length === 0 ? (
                  <div className="p-7 text-center text-xs text-slate-500 space-y-2">
                    <Bell className="w-7 h-7 text-slate-300 mx-auto" />
                    <p className="font-semibold text-slate-700">
                      You are all caught up
                    </p>
                    <p>
                      Gate pass submissions and approval updates will appear here in
                      real time.
                    </p>
                  </div>
                ) : (
                  notifications.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        if (!item.read) onMarkRead(item.id);
                        onNavigateUrl(item.safeInternalUrl, item);
                        setIsOpen(false);
                      }}
                      className={`w-full text-left px-4 py-3 hover:bg-blue-50/70 transition-colors flex items-start gap-3 ${
                        item.read ? 'bg-white' : 'bg-blue-50/40'
                      }`}
                    >
                      <span
                        className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                          item.read ? 'bg-slate-300' : 'bg-[#1768eb]'
                        }`}
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-xs text-slate-900 truncate">
                            {item.title}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </div>
                        <p className="text-xs text-slate-600 leading-snug line-clamp-2">
                          {item.body}
                        </p>
                        <div className="flex items-center justify-between text-[10px] text-slate-400 font-medium">
                          <span>{item.gatePassNo}</span>
                          <span>{formatIST(item.createdAt)}</span>
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>

              {pushPermission !== 'granted' && (
                <div className="p-3 bg-blue-50 border-t border-blue-100 flex items-center justify-between gap-2 text-xs">
                  <span className="text-blue-900 font-semibold">
                    {pushPermission === 'denied'
                      ? 'Browser push blocked in site settings'
                      : 'Enable instant browser push alerts'}
                  </span>
                  {pushPermission === 'default' && (
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={() => void onRequestEnablePush().catch(() => {})}
                      className="px-3 py-1.5 rounded-lg bg-[#1768eb] hover:bg-[#0b235a] text-white font-bold shrink-0 disabled:opacity-50"
                    >
                      {pushBusy ? 'Enabling…' : 'Enable'}
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="p-4 space-y-4 max-h-[390px] overflow-y-auto text-xs">
              <div className="flex items-center justify-between">
                <h4 className="font-extrabold text-slate-900 text-sm">
                  Push &amp; Inbox Preferences
                </h4>
                <button
                  type="button"
                  onClick={() => setActiveTab('INBOX')}
                  className="text-xs font-bold text-[#1768eb] hover:underline"
                >
                  Back to Inbox
                </button>
              </div>

              {settingsError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-[11px] font-semibold flex items-start gap-2">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                  <span>{settingsError}</span>
                </div>
              )}

              {/* Permission status */}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700">Browser Permission</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                      pushPermission === 'granted'
                        ? 'bg-emerald-100 text-emerald-800'
                        : pushPermission === 'denied'
                        ? 'bg-rose-100 text-rose-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {pushPermission}
                  </span>
                </div>
                {pushStatusMessage && (
                  <p className="text-[11px] text-slate-600">{pushStatusMessage}</p>
                )}
                {pushPermission === 'default' && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={() => {
                      setSettingsError(null);
                      void onRequestEnablePush()
                        .then(() => loadSettingsData())
                        .catch((err: unknown) => {
                          setSettingsError(
                            formatUserErrorMessage(
                              err,
                              'Unable to enable browser notifications right now.'
                            )
                          );
                        });
                    }}
                    className="w-full py-2 px-3 rounded-xl bg-[#0b235a] hover:bg-[#1768eb] text-white font-bold transition-colors disabled:opacity-50"
                  >
                    {pushBusy ? 'Enabling Notifications…' : 'Enable Browser Notifications'}
                  </button>
                )}
              </div>

              {/* Toggles */}
              {prefs && (
                <div className="space-y-2">
                  <label className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50">
                    <div>
                      <span className="font-bold text-slate-800 block">
                        Browser Push Alerts
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Deliver real-time alerts when tab is closed
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={prefs.pushEnabled}
                      onChange={(e) =>
                        void handleTogglePref('pushEnabled', e.target.checked)
                      }
                      className="w-4 h-4 accent-[#1768eb]"
                    />
                  </label>
                  <label className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50">
                    <div>
                      <span className="font-bold text-slate-800 block">
                        In-App Notification Inbox
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Show updates in your dashboard bell inbox
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={prefs.inAppEnabled}
                      onChange={(e) =>
                        void handleTogglePref('inAppEnabled', e.target.checked)
                      }
                      className="w-4 h-4 accent-[#1768eb]"
                    />
                  </label>
                </div>
              )}

              {/* Test push button */}
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={sendingTest || pushPermission !== 'granted'}
                  onClick={() => void handleSendTest()}
                  className="w-full py-2 px-3 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#0b235a] font-bold border border-blue-200 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {sendingTest ? 'Sending Test Push…' : 'Send Test Notification'}
                  </span>
                </button>
                {testPushMsg && (
                  <p className="text-[11px] text-slate-600 bg-slate-50 p-2 rounded-lg border border-slate-200">
                    {testPushMsg}
                  </p>
                )}
              </div>

              {/* Active devices */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Registered Browsers</span>
                  </span>
                  {loadingSettings && (
                    <span className="text-[11px] text-slate-400">Refreshing…</span>
                  )}
                </div>

                {devices.length === 0 ? (
                  <p className="text-[11px] text-slate-400 p-2 bg-slate-50 rounded-lg">
                    No push devices registered yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {devices.slice(0, 5).map((dev) => (
                      <div
                        key={dev.id}
                        className="p-2.5 rounded-xl border border-slate-200 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-800 flex items-center gap-1.5">
                            <Laptop className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            <span className="truncate">
                              {dev.browserName} ({dev.platform})
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {dev.isActive ? (
                              <span className="text-emerald-700 font-bold">
                                Active
                              </span>
                            ) : (
                              <span className="text-slate-400">Inactive</span>
                            )}{' '}
                            • Seen {formatIST(dev.lastSeenAt)}
                          </div>
                        </div>
                        {dev.isActive && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveDevice(dev.deviceId)}
                            title="Deactivate this browser"
                            className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
