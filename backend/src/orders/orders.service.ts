import { DestinationType, OrderStatus, Prisma, Role, WaterType } from '@prisma/client';
import { prisma } from '../prisma';
import { badRequest, forbidden, notFound } from '../common/utils/errors';
import { audit } from '../common/utils/audit';
import { paginate, serializeDelivery } from '../common/utils/serialize';
import { createNotification } from '../notifications/notification.service';
import type { Actor } from '../deliveries/delivery.service';
import { confirmDelivery, createDelivery } from '../deliveries/delivery.service';
import { applyOrderDeposit } from './order-deposit.service';

const ORDER_INCLUDE = {
  customer: { select: { id: true, name: true, phone: true } },
  company: { select: { id: true, name: true } },
  office: { select: { id: true, name: true, address: true, latitude: true, longitude: true } },
  createdBy: { select: { id: true, fullName: true } },
  deliveredBy: { select: { id: true, fullName: true } },
  delivery: { select: { id: true, status: true, confirmedAt: true } },
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

export function serializeOrder(o: OrderRow) {
  return {
    id: o.id,
    destinationType: o.destinationType,
    customerId: o.customerId ?? null,
    customerName: o.customerName,
    contactPhone: o.contactPhone ?? null,
    address: o.address ?? null,
    latitude: o.latitude == null ? null : Number(o.latitude),
    longitude: o.longitude == null ? null : Number(o.longitude),
    companyId: o.companyId ?? null,
    companyName: o.company?.name ?? null,
    officeId: o.officeId ?? null,
    officeName: o.office?.name ?? null,
    officeAddress: o.office?.address ?? null,
    officeLatitude: o.office?.latitude == null ? null : Number(o.office.latitude),
    officeLongitude: o.office?.longitude == null ? null : Number(o.office.longitude),
    waterType: o.waterType,
    bottleCount: o.bottleCount,
    note: o.note ?? null,
    useDeposit: o.useDeposit,
    depositApplied: Number(o.depositApplied),
    status: o.status,
    requestedAt: o.requestedAt,
    createdByName: o.createdBy.fullName,
    deliveredByName: o.deliveredBy?.fullName ?? null,
    deliveredAt: o.deliveredAt ?? null,
    deliveryId: o.deliveryId ?? null,
    deliveryStatus: o.delivery?.status ?? null,
    deliveryConfirmedAt: o.delivery?.confirmedAt ?? null,
    cancelledAt: o.cancelledAt ?? null,
    cancelReason: o.cancelReason ?? null,
  };
}

export interface CreateOrderInput {
  destinationType?: DestinationType;
  customerId?: string;
  customerName?: string;
  contactPhone?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  companyId?: string;
  officeId?: string;
  waterType?: WaterType;
  bottleCount: number;
  note?: string;
  /** HOME + customerId only: settle from the customer's deposit on delivery. */
  useDeposit?: boolean;
}

/** Admin only: write down a place that asked for water. */
export async function createOrder(input: CreateOrderInput, actor: Actor, req?: never) {
  if (actor.role !== Role.ADMIN) {
    throw forbidden('Sifarişi yalnız administrator yarada bilər.');
  }

  const destinationType = input.destinationType ?? DestinationType.HOME;
  if (input.useDeposit && destinationType !== DestinationType.HOME) {
    throw badRequest('Depozitdən istifadə yalnız müştəriyə bağlı ev sifarişində mümkündür.');
  }
  let customerId: string | null = input.customerId ?? null;
  let customerName = input.customerName?.trim() ?? '';
  let contactPhone = input.contactPhone?.trim() || null;
  let address = input.address?.trim() || null;
  let latitude = input.latitude ?? null;
  let longitude = input.longitude ?? null;

  if (destinationType === DestinationType.COMPANY) {
    if (!input.companyId || !input.officeId) {
      throw badRequest('Şirkət sifarişində şirkət və ofis seçilməlidir.');
    }
    const office = await prisma.office.findUnique({
      where: { id: input.officeId },
      include: { company: { select: { id: true, name: true, isActive: true } } },
    });
    if (!office) throw notFound('Ofis tapılmadı.');
    if (office.companyId !== input.companyId) throw badRequest('Seçilmiş ofis seçilmiş şirkətə aid deyil.');
    if (!office.isActive) throw badRequest('Bu ofis artıq fəaliyyət göstərmir.');
    if (!office.company.isActive) throw badRequest('Bu şirkət artıq fəaliyyət göstərmir.');

    // A company order names the office, not a person. Snapshot the branch
    // address/pin so the order still points at the right building if the
    // office is later edited.
    customerId = null;
    customerName = office.company.name;
    contactPhone = null;
    address = `${office.company.name} - ${office.name}`;
    latitude = office.latitude == null ? null : Number(office.latitude);
    longitude = office.longitude == null ? null : Number(office.longitude);
  } else {
    if (!address || address.length < 3) throw badRequest('Ev sifarişində ünvan ən azı 3 simvol olmalıdır.');
    if ((latitude == null) !== (longitude == null)) {
      throw badRequest('Xəritə nöqtəsi üçün həm en, həm də uzunluq yazılmalıdır.');
    }
    if (customerId) {
      const customer = await prisma.customer.findUnique({
        where: { id: customerId },
        select: { id: true, name: true, phone: true, address: true, latitude: true, longitude: true },
      });
      if (!customer) throw notFound('Müştəri tapılmadı.');
      if (customerName.length < 2) customerName = customer.name;
      if (!contactPhone) contactPhone = customer.phone;
      if (latitude == null && longitude == null && customer.latitude != null && customer.longitude != null) {
        latitude = Number(customer.latitude);
        longitude = Number(customer.longitude);
      }
    }
    if (input.useDeposit && !customerId) {
      throw badRequest('Depozitdən istifadə üçün sifariş seçilmiş müştəriyə bağlı olmalıdır.');
    }
    if (customerName.length < 2) throw badRequest('Müştərinin adı və ya müştəri seçilməlidir.');
  }

  const row = await prisma.order.create({
    data: {
      destinationType,
      customerId,
      customerName,
      contactPhone,
      address,
      latitude,
      longitude,
      companyId: destinationType === DestinationType.COMPANY ? input.companyId : null,
      officeId: destinationType === DestinationType.COMPANY ? input.officeId : null,
      waterType: input.waterType ?? WaterType.FILTERED,
      bottleCount: input.bottleCount,
      note: input.note?.trim() || null,
      useDeposit: Boolean(input.useDeposit),
      createdById: actor.id,
    },
    include: ORDER_INCLUDE,
  });

  await audit({
    actorId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.role,
    action: 'order.created',
    entityType: 'order',
    entityId: row.id,
    after: {
      customerName: row.customerName,
      address: row.address,
      bottleCount: row.bottleCount,
      waterType: row.waterType,
      useDeposit: row.useDeposit,
    },
    req,
  });

  return serializeOrder(row);
}

export interface ListOrdersQuery {
  status?: OrderStatus;
  search?: string;
  page?: number;
  pageSize?: number;
}

/**
 * Admin sees every order; a worker sees what is still waiting plus the orders
 * they themselves delivered. Nobody sees another worker's history.
 */
export async function listOrders(query: ListOrdersQuery, actor: Actor) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 50));

  const and: Prisma.OrderWhereInput[] = [];
  if (actor.role !== Role.ADMIN) {
    and.push({
      OR: [{ status: OrderStatus.PENDING }, { status: OrderStatus.DELIVERED, deliveredById: actor.id }],
    });
  }
  if (query.status) and.push({ status: query.status });
  if (query.search) {
    and.push({
      OR: [
        { customerName: { contains: query.search, mode: 'insensitive' } },
        { address: { contains: query.search, mode: 'insensitive' } },
        { contactPhone: { contains: query.search } },
        { company: { name: { contains: query.search, mode: 'insensitive' } } },
        { office: { name: { contains: query.search, mode: 'insensitive' } } },
      ],
    });
  }

  const where: Prisma.OrderWhereInput = and.length ? { AND: and } : {};

  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      // PENDING first (enum order), newest inside each group.
      orderBy: [{ status: 'asc' }, { requestedAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: ORDER_INCLUDE,
    }),
    prisma.order.count({ where }),
  ]);

  return paginate(rows.map(serializeOrder), total, page, pageSize);
}

export interface FulfillOrderInput {
  bottleCount?: number;
  note?: string;
}

/**
 * Worker: "I have delivered this order."
 *
 * It creates the ordinary delivery row (so price, debt, reports and stock all
 * keep working) and then marks the order DELIVERED. The stock confession is
 * attempted immediately; if the worker has not been issued enough bottles the
 * delivery stays pending and the worker can confirm it after the stock arrives.
 *
 * The delivery's idempotency key is derived from the order id, so two taps (or
 * a retry after a dropped response) can never create two deliveries.
 */
export async function fulfillOrder(id: string, input: FulfillOrderInput, actor: Actor, req?: never) {
  const order = await prisma.order.findUnique({ where: { id }, include: ORDER_INCLUDE });
  if (!order) throw notFound('Sifariş tapılmadı.');

  if (order.status === OrderStatus.CANCELLED) {
    throw badRequest('Bu sifariş ləğv edilib.');
  }

  if (order.status === OrderStatus.DELIVERED) {
    if (order.deliveredById !== actor.id) {
      throw badRequest(
        `Bu sifariş artıq ${order.deliveredBy?.fullName ?? 'başqa işçi'} tərəfindən çatdırılıb.`,
      );
    }
    if (!order.deliveryId) throw notFound('Sifarişin çatdırılması tapılmadı.');
    const delivery = await prisma.delivery.findUnique({
      where: { id: order.deliveryId },
      include: { customer: { select: { id: true, name: true, phone: true, address: true, latitude: true, longitude: true } }, worker: { select: { id: true, fullName: true, username: true } }, company: { select: { id: true, name: true } }, office: { select: { id: true, name: true, address: true, latitude: true, longitude: true } }, confirmedBy: { select: { id: true, fullName: true } } },
    });
    // A retried "Çatdırdım" after the stock was fixed and confirmed must still
    // settle the deposit the admin asked for when creating the order.
    if (order.useDeposit && Number(order.depositApplied) === 0 && delivery?.confirmedAt) {
      await applyOrderDeposit(order.id, actor);
    }
    const refreshed = await prisma.order.findUniqueOrThrow({ where: { id }, include: ORDER_INCLUDE });
    return {
      order: serializeOrder(refreshed),
      delivery: delivery ? serializeDelivery(delivery as never) : null,
      duplicate: true,
      confirmed: Boolean(delivery?.confirmedAt),
    };
  }

  const bottleCount = input.bottleCount ?? order.bottleCount;
  const note = input.note?.trim() || order.note || undefined;

  const result = await createDelivery(
    {
      idempotencyKey: `order:${order.id}`,
      customerId: order.customerId ?? undefined,
      customerName: order.customerName,
      contactPhone: order.contactPhone ?? undefined,
      address: order.address ?? undefined,
      waterType: order.waterType,
      destinationType: order.destinationType,
      companyId: order.companyId ?? undefined,
      officeId: order.officeId ?? undefined,
      bottleCount,
      note,
    },
    actor,
  );

  // Claim the order. Only one worker can move it PENDING -> DELIVERED; a
  // concurrent caller loses here but still shares the same delivery row.
  const deliveryId = (result.delivery as { id: string }).id;
  const claimed = await prisma.order.updateMany({
    where: { id, status: OrderStatus.PENDING },
    data: {
      status: OrderStatus.DELIVERED,
      deliveredById: actor.id,
      deliveredAt: new Date(),
      deliveryId,
    },
  });

  const after = await prisma.order.findUniqueOrThrow({ where: { id }, include: ORDER_INCLUDE });
  if (claimed.count === 0 && after.deliveredById !== actor.id) {
    throw badRequest(
      `Bu sifariş artıq ${after.deliveredBy?.fullName ?? 'başqa işçi'} tərəfindən çatdırılıb.`,
    );
  }

  // Record the physical handover in the stock ledger too, when possible. Not
  // being able to confirm (too few bottles issued) must not lose the delivery:
  // the row stays pending and the worker confirms it after a stock issue.
  let confirmed = Boolean(after.delivery?.confirmedAt);
  let confirmError: string | null = null;
  if (!confirmed) {
    try {
      await confirmDelivery(deliveryId, actor, { note });
      confirmed = true;
    } catch (err) {
      confirmError = err instanceof Error ? err.message : 'Stok təsdiqlənmədi.';
    }
  }

  // If the admin asked to settle this order from the customer's deposit, do it
  // now that the delivery is confirmed and its price is known. A delivery
  // whose stock could not be confirmed yet keeps depositApplied = 0; the
  // deposit is applied when the confirmation later succeeds.
  let depositApplied = 0;
  if (confirmed && order.useDeposit) {
    const deposit = await applyOrderDeposit(order.id, actor);
    depositApplied = deposit.applied;
  }

  const finalOrder = await prisma.order.findUniqueOrThrow({ where: { id }, include: ORDER_INCLUDE });

  await audit({
    actorId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.role,
    action: 'order.fulfilled',
    entityType: 'order',
    entityId: order.id,
    before: { status: order.status },
    after: {
      status: OrderStatus.DELIVERED,
      deliveryId,
      bottleCount,
      confirmed,
      depositApplied,
    },
    req,
  });

  await createNotification({
    actorId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.role,
    kind: 'ORDER',
    action: 'ORDER_DELIVERED',
    title: 'Sifariş çatdırıldı',
    message:
      `${order.customerName}: ${bottleCount} bidon ${order.waterType === WaterType.SPRING ? 'bulaq' : 'filtr'} su. ` +
      `Çatdırılma qeydə alındı${confirmed ? ' və stokdan çıxdı' : ', stok təsdiqi gözləyir'}.` +
      (depositApplied > 0 ? ` Depozitdən ${depositApplied.toFixed(2)} AZN ödənildi.` : ''),
    waterType: order.waterType,
    bottleCount,
    note,
    relatedId: deliveryId,
  });

  return {
    order: serializeOrder(finalOrder),
    delivery: result.delivery,
    duplicate: result.duplicate,
    confirmed,
    confirmError,
    depositApplied,
  };
}

/** Admin only: withdraw a request before anyone delivers it. */
export async function cancelOrder(id: string, reason: string, actor: Actor, req?: never) {
  if (actor.role !== Role.ADMIN) throw forbidden('Sifarişi yalnız administrator ləğv edə bilər.');
  const before = await prisma.order.findUnique({ where: { id } });
  if (!before) throw notFound('Sifariş tapılmadı.');
  if (before.status !== OrderStatus.PENDING) {
    throw badRequest('Yalnız gözləyən sifariş ləğv edilə bilər.');
  }

  const row = await prisma.order.update({
    where: { id },
    data: {
      status: OrderStatus.CANCELLED,
      cancelledAt: new Date(),
      cancelReason: reason.trim(),
    },
    include: ORDER_INCLUDE,
  });

  await audit({
    actorId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.role,
    action: 'order.cancelled',
    entityType: 'order',
    entityId: id,
    before: { status: before.status },
    after: { status: OrderStatus.CANCELLED, reason: reason.trim() },
    req,
  });

  return serializeOrder(row);
}
