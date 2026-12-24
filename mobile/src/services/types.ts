import type {
  AdminDashboard,
  AppSettings,
  AuditLogEntry,
  Customer,
  CustomerDeposit,
  CustomerDetail,
  DateRangePreset,
  DebtAdjustmentType,
  DebtSummaryRow,
  Delivery,
  DeliveryDetail,
  DeliveryStatus,
  DestinationType,
  Expense,
  ExpenseCategory,
  InventorySummary,
  InventoryTransaction,
  InventoryTxType,
  MyStock,
  Paginated,
  PaginatedAmounts,
  Payment,
  PaymentMethod,
  PriceChangeRequest,
  PriceRequestStatus,
  PriceHistoryEntry,
  Report,
  RevenueBreakdown,
  User,
  WaterPrice,
  WaterType,
  WorkerDashboard,
  WorkerStats,
  WorkerType,
} from '../types';

/**
 * Base API host.
 *
 * IMPORTANT: `localhost` refers to the phone itself, not your computer. Use:
 *   - Android emulator  -> http://10.0.2.2:4000/api/v1
 *   - Real device (Wi-Fi)-> http://<your-computer-LAN-IP>:4000/api/v1
 *   - Production        -> https://your-domain.com/api/v1
 * See README.md ("Server ünvanını dəyişmək").
 */
export const API_BASE_URL = 'https://farah-water.vercel.app/api/v1';

export interface ApiEnvelope<T> {
  data: T;
  meta?: { duplicate?: boolean };
}

/**
 * Base64 encoder for binary payloads (used to share exported PDFs).
 * React Native's Hermes runtime provides `btoa` but it is not in the TS DOM
 * lib, so we declare it and keep a pure-JS fallback for safety.
 */
export function base64Encode(bytes: Uint8Array): string {
  const g = globalThis as unknown as { btoa?: (s: string) => string };
  if (typeof g.btoa === 'function') return g.btoa(binaryStringFrom(bytes));

  // Pure-JS fallback (no dependency on a host implementation).
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : alphabet[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : alphabet[b2 & 0x3f];
  }
  return out;
}

function binaryStringFrom(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return out;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string = 'ERROR',
    public readonly details?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** True when retrying later could plausibly succeed (offline queue). */
  get isRetryable(): boolean {
    return this.status === 0 || this.status >= 500 || this.status === 429;
  }

  get isAuthError(): boolean {
    return this.status === 401;
  }
}

// ------------------------------- auth -------------------------------------

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface AuthResult {
  user: User;
  tokens: AuthTokens;
}

// ------------------------------ payloads ----------------------------------

/**
 * What a worker submits. Deliberately no `unitPrice` and no `paidAmount`:
 * the server derives the price and the admin records the money, so a client
 * that sends either is ignored rather than trusted.
 */
export interface CreateDeliveryPayload {
  /** Client-generated UUID. Makes the request idempotent (offline replay safe). */
  idempotencyKey: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  waterType: WaterType;
  destinationType: DestinationType;
  companyId?: string;
  officeId?: string;
  /** Required when destinationType is HOME. */
  address?: string;
  contactPhone?: string;
  bottleCount: number;
  workerId?: string;
  deliveredAt?: string;
  note?: string;
}

export interface CreatePaymentPayload {
  idempotencyKey: string;
  deliveryId: string;
  amount: string;
  method?: PaymentMethod;
  paidAt?: string;
  note?: string;
}

export interface ListDeliveriesParams {
  workerId?: string;
  customerId?: string;
  status?: DeliveryStatus;
  waterType?: WaterType;
  destinationType?: DestinationType;
  companyId?: string;
  officeId?: string;
  search?: string;
  preset?: DateRangePreset;
  from?: string;
  to?: string;
  onlyDebts?: boolean;
  /** 'PENDING' = təsdiq gözləyir, 'CONFIRMED' = stok artıq çıxıb. */
  confirmation?: 'PENDING' | 'CONFIRMED';
  page?: number;
  pageSize?: number;
  sortBy?: 'deliveredAt' | 'totalAmount' | 'debtAmount' | 'bottleCount';
  sortDir?: 'asc' | 'desc';
}

export interface ListPaymentsParams {
  deliveryId?: string;
  workerId?: string;
  customerId?: string;
  method?: PaymentMethod;
  preset?: DateRangePreset;
  from?: string;
  to?: string;
  search?: string;
  includeVoided?: boolean;
  page?: number;
  pageSize?: number;
}

export interface ListCustomersParams {
  search?: string;
  onlyDebtors?: boolean;
  preset?: DateRangePreset;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface CreateWorkerPayload {
  fullName: string;
  username: string;
  phone?: string;
  email?: string;
  password?: string;
  /** Anbardar or adi isci; the server defaults to REGULAR when omitted. */
  workerType?: WorkerType;
}

export interface CreateCustomerPayload {
  name: string;
  address: string;
  phone?: string;
  note?: string;
}

export interface StockMovementPayload {
  waterType: WaterType;
  bottleCount: number;
  note?: string;
  idempotencyKey?: string;
  /** Only /return and /distribute name another worker. */
  workerId?: string;
}

export interface CreateDepositPayload {
  idempotencyKey?: string;
  customerId: string;
  type: 'DEPOSIT_IN' | 'DEPOSIT_OUT' | 'ADJUSTMENT';
  /** Positive for IN/OUT; signed for ADJUSTMENT. */
  amount: string | number;
  bottleCount: number;
  /** Required reason of the deposit movement (at least 3 chars). */
  note: string;
  occurredAt?: string;
}

export interface CreateExpensePayload {
  idempotencyKey?: string;
  category: ExpenseCategory;
  waterType?: WaterType;
  amount: string;
  note?: string;
  spentAt?: string;
}

export interface CreateAdjustmentPayload {
  deliveryId: string;
  type: DebtAdjustmentType;
  amount: string;
  reason: string;
}

export interface RangeParams {
  preset?: DateRangePreset;
  from?: string;
  to?: string;
}

export interface ReportParams extends RangeParams {
  type: 'daily' | 'period' | 'worker' | 'customer' | 'inventory' | 'payments' | 'deliveries';
  workerId?: string;
  customerId?: string;
  /** 'xlsx' is the styled modern workbook; 'xls' is legacy Excel 97-2003. */
  format?: 'json' | 'csv' | 'pdf' | 'xlsx' | 'xls';
  /** Only meaningful on /reports/monthly: "YYYY-MM", "last", or omitted. */
  month?: string;
  /** Only meaningful on /reports/yearly: "YYYY", "last", or omitted. */
  year?: string;
}

export interface ListInventoryParams {
  type?: InventoryTxType;
  workerId?: string;
  deliveryId?: string;
  preset?: DateRangePreset;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

// ------------------------------ API surface --------------------------------

/** Shape of the backend's route table, used to build the typed client. */
export interface ApiSurface {
  login: { POST: [AuthResult] };
  refresh: { POST: [AuthResult] };
  logout: { POST: [{ success: boolean }] };
  me: { GET: [User] };
  changePassword: { POST: [{ success: boolean }] };
  updateProfile: { PATCH: [User] };

  dashboardWorker: { GET: [WorkerDashboard] };
  dashboardAdmin: { GET: [AdminDashboard] };
  revenue: { GET: [RevenueBreakdown] };

  workersList: { GET: [Paginated<User>] };
  workersStats: { GET: [WorkerStats[]] };
  workerCreate: { POST: [{ user: User; temporaryPassword?: string }] };
  workerUpdate: { PATCH: [User] };
  workerReset: { POST: [{ temporaryPassword: string }] };
  workerDetail: { GET: [User & { stockInHand: number; outstandingDebt: number }] };

  customersList: { GET: [Paginated<Customer>] };
  customerCreate: { POST: [{ customer: Customer; created: boolean }] };
  customerDetail: { GET: [CustomerDetail] };
  customerUpdate: { PATCH: [Customer] };

  deliveriesList: { GET: [Paginated<Delivery>] };
  deliveryCreate: { POST: [Delivery] };
  deliveryDetail: { GET: [DeliveryDetail] };
  deliveryUpdate: { PATCH: [Delivery] };
  deliveryCancel: { POST: [Delivery] };

  paymentsList: { GET: [PaginatedAmounts<Payment>] };
  paymentCreate: { POST: [Payment] };
  paymentHistory: { GET: [Payment[]] };
  paymentVoid: { POST: [Payment] };

  debtsList: { GET: [PaginatedAmounts<Delivery> & { totalDebt: number }] };
  debtsSummary: { GET: [DebtSummaryRow[]] };
  adjustmentsCreate: { POST: [DebtAdjustmentType] };

  inventorySummary: { GET: [InventorySummary] };
  myStock: { GET: [MyStock] };
  inventoryTransactions: { GET: [Paginated<InventoryTransaction>] };
  stockIn: { POST: [{ transactionId: string; duplicate: boolean; newBalance: number }] };
  issue: { POST: [{ transactionId: string; duplicate: boolean; newBalance: number }] };
  returnStock: { POST: [{ transactionId: string; duplicate: boolean; newBalance: number }] };
  writeOff: { POST: [{ transactionId: string; duplicate: boolean; newBalance: number }] };
  distribute: { POST: [{ transactionId: string; duplicate: boolean; newBalance: number }] };

  prices: { GET: [WaterPrice[]] };
  priceHistory: { GET: [Paginated<PriceHistoryEntry>] };
  priceSet: { PUT: [{ changed: boolean; waterType: WaterType; price: number; oldPrice: number }] };
  priceRequests: { GET: [Paginated<PriceChangeRequest>] };
  priceRequestCreate: { POST: [PriceChangeRequest] };
  priceRequestReview: {
    PATCH: [{ request: PriceChangeRequest; historyId: string | null; price: number | null }];
  };

  deposits: {
    GET: [Paginated<CustomerDeposit> & { totals: { amount: number; bottleCount: number } }];
  };
  depositSummary: { GET: [{ balance: number; bottleBalance: number; movements: number; lastMovementAt: string | null }] };
  depositCreate: { POST: [{ deposit: CustomerDeposit; duplicate: boolean; balance: number; bottleBalance: number }] };
  expenses: { GET: [Paginated<Expense> & { totalAmount: number }] };
  expenseCreate: { POST: [{ expense: Expense; duplicate: boolean }] };
  expenseVoid: { POST: [Expense] };

  reports: { GET: [Report] };
  auditLogs: { GET: [Paginated<AuditLogEntry>] };
  settings: { GET: [AppSettings] };
  settingsUpdate: { PATCH: [AppSettings] };
}

export type ReportType = ReportParams['type'];
