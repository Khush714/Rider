import type { OrderDTO } from "@/lib/redesign/order-config";

export type { OrderDTO, OrderEventDTO, OrderStatus, OrderAction, StageView, StepState } from "@/lib/redesign/order-config";

export type RiderDTO = {
  id: number;
  fullName: string;
  phone: string;
  phoneFormatted: string;
  vehicleType: string;
  vehicleNumber: string;
  city: string;
  zone: string;
  rating: number;
  ratingCount: number;
  accountStatus: string;
  isVerified: boolean;
  memberSince: string;
  isOnline: boolean;
  acceptingOrders: boolean;
  onlineSince: string | null;
  onlineSecondsToday: number;
  lastLocation: { lat: number; lng: number; at: string } | null;
};

export type StatPoint = {
  day: string;
  label: string;
  earningsPaise: number;
  deliveries: number;
};

export type StatsDTO = {
  today: { earningsPaise: number; deliveries: number; onlineSeconds: number };
  week: { earningsPaise: number; deliveries: number };
  month: { earningsPaise: number; deliveries: number };
  lifetime: { deliveries: number; rating: number; ratingCount: number };
  acceptanceRate: number | null;
  onTimeRate: number | null;
  weeklySeries: StatPoint[];
  availablePaise: number;
};

export type RiderStateDTO = {
  serverNow: string;
  rider: RiderDTO;
  activeOrder: OrderDTO | null;
  offer: OrderDTO | null;
  stats: StatsDTO;
  unreadNotifications: number;
};

export type PayoutDTO = {
  id: string;
  amountPaise: number;
  status: string;
  reference: string;
  method: string;
  note: string | null;
  createdAt: string;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
};

export type EarningsDTO = {
  serverNow: string;
  range: "week" | "month";
  summary: {
    todayPaise: number;
    weekPaise: number;
    monthPaise: number;
    availablePaise: number;
    lifetimePaise: number;
    todayDeliveries: number;
    weekDeliveries: number;
    monthDeliveries: number;
  };
  series: StatPoint[];
  breakdown: {
    basePaise: number;
    distancePaise: number;
    tipPaise: number;
    incentivePaise: number;
    totalPaise: number;
  };
  payouts: PayoutDTO[];
  pendingPayout: PayoutDTO | null;
  minPayoutPaise: number;
};

export type NotificationDTO = {
  id: number;
  category: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
};

export type PreferencesDTO = {
  pushEnabled: boolean;
  offerSound: boolean;
  payoutAlerts: boolean;
  announcements: boolean;
  shareLocation: boolean;
  navApp: string;
};

export type DocumentDTO = {
  id: number;
  kind: string;
  label: string;
  status: string;
  note: string | null;
};

export type DeliveryListDTO = {
  items: OrderDTO[];
  total: number;
  limit: number;
  offset: number;
};

export type RouteDTO = {
  source: "osrm" | "estimate";
  coordinates: [number, number][];
  distanceKm: number;
  durationMin: number;
};
