// Shared by the profile UI, server defaults, and notification delivery.
const DEFAULT_CHANNELS = {
  orders: { in_app: true, push: true, email: true },
  sla: { in_app: false, push: false, email: true },
  tasks: { in_app: true, push: true, email: true },
  maintenance: { in_app: true, push: true, email: true },
  events: { in_app: true, push: true, email: true },
  expenses: { in_app: true, push: false, email: true },
  stock: { in_app: true, push: false, email: true },
  system: { in_app: true, push: true, email: true },
  other: { in_app: true, push: false, email: true },
};

export function defaultNotificationPreferences() {
  return {
    channels: structuredClone(DEFAULT_CHANNELS),
    sla_alerts: { warning: true, overdue: true, follow_up: false, share_escalation: false, receive_escalation: false },
    digest: "daily",
    quiet_hours: { enabled: false, start: "21:00", end: "08:00", timezone: "Africa/Cairo" },
  };
}
