import {
  DeliveryStatus,
  DebtAdjustmentType,
  DestinationType,
  PaymentMethod,
  Prisma,
  Role,
  WaterType,
  WorkerType,
} from '@prisma/client';
import { prisma } from '../prisma';
import { AppError, badRequest, conflict, forbidden, notFound } from '../common/utils/errors';
import { round2 } from '../common/utils/status';
import { audit } from '../common/utils/audit';
import { paginate, serializeDelivery, serializeDeliveryPriceHistory, serializePayment, serializeDebtAdjustment, serializeInventoryTx } from '../common/utils/serialize';
import { resolveRange, DateRangePreset, parseLocalDateInput } from '../common/utils/date';
import { applyInventoryTx, warehouseKey, workerKey } from '../inventory/inventory.service';
import { resolveSalePrice } from '../prices/prices.service';
import { createNotification } from '../notifications/notification.service';
import { restoreDepositForVoidedPayment } from '../deposits/deposits.service';
import { newIdempotencyKey } from '../auth/tokens';

type PrismaClientLike = Prisma.TransactionClient | typeof prisma;

/** The relation set every deliveries response needs (list, detail, confirm). */
const DELIVERY_RELATIONS = {
  customer: { select: { id: true, name: true, phone: true, address: true, latitude: true, longitude: true } },
  worker: { select: { id: true, fullName: true, username: true } },
  company: { select: { id: true, name: true } },
  office: { select: { id: true, name: true, address: true, latitude: true, longitude: true } },
  confirmedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.DeliveryInclude;

export interface Actor {
  id: string;
  role: Role;
  fullName: string;
  /** null for ADMIN and legacy rows; WAREHOUSE_KEEPER or REGULAR for workers. */
  workerType?: WorkerType | null;
}

/** Delivery status derived from the recorded money, matching the DB check. */
function statusForAmounts(total: Prisma.Decimal, paid: Prisma.Decimal): DeliveryStatus {
  if (paid.lessThanOrEqualTo(0)) return DeliveryStatus.UNPAID;
  if (paid.greaterThanOrEqualTo(total)) return DeliveryStatus.PAID;
  return DeliveryStatus.PARTIAL;
}

/**
 * Recomputes paid / debt / status for a delivery from the immutable money
 * ledger. Status is NEVER accepted from the client - it is always recomputed
 * here, which is what makes "mark as paid without paying" impossible.
 */
export async function recalcDelivery(client: PrismaClientLike, deliveryId: string) {
  const delivery = await client.delivery.findUnique({ where: { id: deliveryId } });
  if (!delivery) throw notFound('Çatdırılma tapılmadı.');
  if (delivery.status === DeliveryStatus.CANCELLED) return delivery;

  const [payments, adjustments] = await Promise.all([
    client.payment.findMany({ where: { deliveryId, voidedAt: null }, select: { amount: true } }),
    client.debtAdjustment.findMany({ where: { deliveryId }, select: { type: true, amount: true } }),
  ]);

  let paid = new Prisma.Decimal(0);
  for (const p of payments) paid = paid.plus(p.amount);
  for (const a of adjustments) {
    paid = a.type === DebtAdjustmentType.INCREASE ? paid.minus(a.amount) : paid.plus(a.amount);
  }
  paid = round2(paid);
  if (paid.isNegative()) paid = new Prisma.Decimal(0);
  if (paid.greaterThan(delivery.totalAmount)) paid = round2(delivery.totalAmount);

  const status = statusForAmounts(delivery.totalAmount, paid);
  const debt = delivery.totalAmount.minus(paid);

  return client.delivery.update({
    where: { id: deliveryId },
    data: { paidAmount: paid, debtAmount: debt, status },
  });
}

export interface CreateDeliveryInput {
  idempotencyKey: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  address?: string;
  contactPhone?: string;
  waterType?: WaterType;
  destinationType?: DestinationType;
  companyId?: string;
  officeId?: string;
  bottleCount: number;
  workerId?: string;
  deliveredAt?: string;
  note?: string;
}

/**
 * The price of one bottle, decided by the server and never by the client.
 *
 * A company delivery is self-pricing: the company holds a contract price per
 * water type, so the amount cannot be argued with in the field. A home delivery
 * uses the company's own sale price for that water type (`WaterPrice`), which
 * only an admin can change; if no price is set it is 0 and the admin can still
 * correct the single delivery afterwards - see `updateDelivery`.
 */
function resolveUnitPrice(
  destinationType: DestinationType,
  waterType: WaterType,
  company: { filteredPrice: Prisma.Decimal; springPrice: Prisma.Decimal } | null,
  homePrice: Prisma.Decimal,
): Prisma.Decimal {
  if (destinationType === DestinationType.COMPANY && company) {
    return waterType === WaterType.SPRING ? round2(company.springPrice) : round2(company.filteredPrice);
  }
  return round2(homePrice);
}

export async function createDelivery(input: CreateDeliveryInput, actor: Actor) {
  if (!input.idempotencyKey) throw badRequest('idempotencyKey tələb olunur.');
  if (!Number.isInteger(input.bottleCount) || input.bottleCount <= 0) {
    throw badRequest('Bidon sayı müsbət tam ədəd olmalıdır.');
  }

  const waterType = input.waterType ?? WaterType.FILTERED;
  const destinationType = input.destinationType ?? DestinationType.HOME;

  // ---- resolve the destination ------------------------------------------
  // A company delivery is identified by company + office, not by a typed
  // address: the office name is the address. Recording both would let the two
  // disagree, and every report grouped by office would then be wrong.
  let companyId: string | null = null;
  let officeId: string | null = null;
  let address: string;
  let company: { id: string; name: string; filteredPrice: Prisma.Decimal; springPrice: Prisma.Decimal } | null = null;

  if (destinationType === DestinationType.COMPANY) {
    if (!input.companyId || !input.officeId) {
      throw badRequest('Şirkətə çatdırılmada şirkət və ofis seçilməlidir.');
    }
    const office = await prisma.office.findUnique({
      where: { id: input.officeId },
      include: { company: { select: { id: true, name: true, isActive: true, filteredPrice: true, springPrice: true } } },
    });
    if (!office) throw notFound('Ofis tapılmadı.');
    if (!office.isActive) throw badRequest('Bu ofis artıq fəaliyyət göstərmir.');
    if (office.companyId !== input.companyId) {
      throw badRequest('Seçilmiş ofis seçilmiş şirkətə aid deyil.');
    }
    if (!office.company.isActive) throw badRequest('Bu şirkət artıq fəaliyyət göstərmir.');
    companyId = office.company.id;
    officeId = office.id;
    address = `${office.company.name} - ${office.name}`;
    company = office.company;
  } else {
    address = input.address?.trim() ?? '';
    if (address.length < 3) throw badRequest('Evə çatdırılmada ünvan ən azı 3 simvol olmalıdır.');
    // Only a home delivery has a customer to name. For a company the customer
    // is derived from the company below.
    if (!input.customerId && !input.customerName?.trim()) {
      throw badRequest('Müştərinin adı və ya müştəri seçilməlidir.');
    }
  }

  // ---- price: server-decided --------------------------------------------
  // Home deliveries use the company sale price for this water type; a company
  // drop keeps its contract price.
  const homePrice = await resolveSalePrice(waterType);
  const unitPrice = resolveUnitPrice(destinationType, waterType, company, homePrice);

  // Workers always deliver as themselves; an admin may record on someone's behalf.
  const workerId = actor.role === Role.ADMIN && input.workerId ? input.workerId : actor.id;

  const worker = await prisma.user.findUnique({ where: { id: workerId }, select: { id: true, isActive: true } });
  if (!worker) throw notFound('İşçi tapılmadı.');
  if (!worker.isActive) throw badRequest('Bu işçinin hesabı deaktivdir.');

  let deliveredAt = new Date();
  if (input.deliveredAt) {
    try {
      deliveredAt = parseLocalDateInput(input.deliveredAt);
    } catch {
      throw badRequest('Çatdırılma tarixi düzgün deyil.');
    }
    if (deliveredAt.getTime() > Date.now() + 60_000) {
      throw badRequest('Çatdırılma tarixi gələcəkdə ola bilməz.');
    }
  }

  const totalAmount = round2(unitPrice.mul(input.bottleCount));

  const result = await prisma.$transaction(async (tx) => {
    // Idempotency: the same key always returns the same delivery.
    const existing = await tx.delivery.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      const full = await tx.delivery.findUniqueOrThrow({
        where: { id: existing.id },
        include: DELIVERY_RELATIONS,
      });
      return { delivery: serializeDelivery(full as never), duplicate: true };
    }

    // ---- resolve customer -------------------------------------------------
    let customerId = input.customerId;
    if (!customerId && destinationType === DestinationType.COMPANY) {
      // A company delivery names a company, not a person, so the form asks for
      // no customer at all. Attach the company itself: every report, debt view
      // and invoice already reads through this relation, and a company drop
      // still has to appear in them.
      const companyCustomer = await tx.customer.findFirst({
        where: { name: { equals: company!.name, mode: 'insensitive' }, address: { equals: address, mode: 'insensitive' } },
        select: { id: true },
      });
      customerId = companyCustomer
        ? companyCustomer.id
        : (await tx.customer.create({ data: { name: company!.name, address }, select: { id: true } })).id;
    } else if (!customerId) {
      const name = input.customerName!.trim();
      const found = await tx.customer.findFirst({
        where: { name: { equals: name, mode: 'insensitive' }, address: { equals: address, mode: 'insensitive' } },
        select: { id: true },
      });
      if (found) {
        customerId = found.id;
        if (input.customerPhone) {
          await tx.customer.updateMany({
            where: { id: customerId, phone: null },
            data: { phone: input.customerPhone },
          });
        }
      } else {
        const created = await tx.customer.create({
          data: { name, address, phone: input.customerPhone ?? null },
          select: { id: true },
        });
        customerId = created.id;
      }
    } else {
      const exists = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } });
      if (!exists) throw notFound('Müştəri tapılmadı.');
    }

    // ---- create the delivery (stock is NOT moved yet) ---------------------
    // A delivery is recorded first and confirmed separately. The bottles stay
    // in the worker's hands until an explicit confirmation, so a mistyped row
    // can be cancelled without ever touching the balance.
    const createdDelivery = await tx.delivery.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        customerId,
        workerId,
        address,
        contactPhone: input.contactPhone ?? null,
        waterType,
        destinationType,
        companyId,
        officeId,
        bottleCount: input.bottleCount,
        unitPrice,
        totalAmount,
        // Always starts unpaid. The worker neither collects nor declares money;
        // the admin records what was actually received. A delivery that began
        // as PAID would be indistinguishable from one nobody ever paid for.
        paidAmount: new Prisma.Decimal(0),
        debtAmount: totalAmount,
        status: DeliveryStatus.UNPAID,
        deliveredAt,
        note: input.note ?? null,
      },
    });

    // A POST answer should carry the same shape as a GET: without the
    // relations the caller gets back a delivery with no customer name and, for
    // a company drop, no office name - the very two fields it just supplied.
    const withRelations = await tx.delivery.findUniqueOrThrow({
      where: { id: createdDelivery.id },
      include: DELIVERY_RELATIONS,
    });

    return { delivery: serializeDelivery(withRelations as never), duplicate: false };
  });

  if (!result.duplicate) {
    await audit({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'delivery.created',
      entityType: 'delivery',
      entityId: (result.delivery as { id: string }).id,
      after: result.delivery,
      meta: {
        bottleCount: input.bottleCount,
        totalAmount: totalAmount.toFixed(2),
        waterType,
        destinationType,
        companyId,
        officeId,
        pending: true,
      },
    });
  }

  return { delivery: result.delivery, duplicate: result.duplicate };
}

export interface ListDeliveriesQuery {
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
  /** 'PENDING' = not yet confirmed, 'CONFIRMED' = stock already moved. */
  confirmation?: 'PENDING' | 'CONFIRMED';
  page?: number;
  pageSize?: number;
  sortBy?: 'deliveredAt' | 'totalAmount' | 'debtAmount' | 'bottleCount';
  sortDir?: 'asc' | 'desc';
}

export async function listDeliveries(query: ListDeliveriesQuery, actor: Actor) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 25));
  const { start, end } = resolveRange(query.preset, query.from ? new Date(query.from) : null, query.to ? new Date(query.to) : null);

  // A worker can only ever list their own deliveries.
  const effectiveWorkerId = actor.role === Role.ADMIN ? query.workerId : actor.id;

  const where: Prisma.DeliveryWhereInput = {
    ...(effectiveWorkerId ? { workerId: effectiveWorkerId } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.waterType ? { waterType: query.waterType } : {}),
    ...(query.destinationType ? { destinationType: query.destinationType } : {}),
    ...(query.companyId ? { companyId: query.companyId } : {}),
    ...(query.officeId ? { officeId: query.officeId } : {}),
    ...(query.onlyDebts ? { debtAmount: { gt: 0 }, status: { not: DeliveryStatus.CANCELLED }, confirmedAt: { not: null } } : {}),
    ...(query.confirmation === 'PENDING' ? { confirmedAt: null } : {}),
    ...(query.confirmation === 'CONFIRMED' ? { confirmedAt: { not: null } } : {}),
    ...(start || end
      ? { deliveredAt: { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) } }
      : {}),
    ...(query.search
      ? {
          OR: [
            { customer: { name: { contains: query.search, mode: 'insensitive' } } },
            { address: { contains: query.search, mode: 'insensitive' } },
            { contactPhone: { contains: query.search } },
            { office: { name: { contains: query.search, mode: 'insensitive' } } },
            { company: { name: { contains: query.search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };

  const orderBy: Prisma.DeliveryOrderByWithRelationInput =
    query.sortBy && query.sortDir
      ? { [query.sortBy]: query.sortDir }
      : { deliveredAt: 'desc' };

  const [rows, total] = await Promise.all([
    prisma.delivery.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: DELIVERY_RELATIONS,
    }),
    prisma.delivery.count({ where }),
  ]);

  return paginate(rows.map(serializeDelivery), total, page, pageSize);
}

export async function getDeliveryDetail(id: string, actor: Actor) {
  const delivery = await prisma.delivery.findUnique({
    where: { id },
    include: {
      ...DELIVERY_RELATIONS,
      payments: {
        orderBy: { paidAt: 'desc' },
        include: { recordedBy: { select: { id: true, fullName: true } } },
      },
      debtsAdj: {
        orderBy: { createdAt: 'desc' },
        include: { createdBy: { select: { id: true, fullName: true } } },
      },
      inventory: { orderBy: { createdAt: 'desc' } },
      priceHistory: {
        orderBy: { changedAt: 'desc' },
        include: { changedBy: { select: { id: true, fullName: true, username: true, role: true } } },
      },
    },
  });
  if (!delivery) throw notFound('Çatdırılma tapılmadı.');

  const isOwner = delivery.workerId === actor.id;
  if (actor.role !== Role.ADMIN && !isOwner) {
    // A worker may only open deliveries they own.
    throw forbidden('Bu çatdırılma sizin hesabınıza aid deyil.');
  }

  return {
    ...serializeDelivery(delivery as never),
    payments: delivery.payments.map(serializePayment),
    debtAdjustments: delivery.debtsAdj.map(serializeDebtAdjustment),
    inventoryTransactions: delivery.inventory.map(serializeInventoryTx),
    priceHistory: delivery.priceHistory.map(serializeDeliveryPriceHistory),
  };
}

export async function confirmDelivery(
  id: string,
  actor: Actor,
  input: { note?: string } = {},
  req?: never,
) {
  const before = await prisma.delivery.findUnique({ where: { id }, include: DELIVERY_RELATIONS });
  if (!before) throw notFound('Çatdırılma tapılmadı.');

  // The driver who owns the delivery may confirm it in the field; an admin may
  // confirm on anyone's behalf. Nobody else can move another worker's stock.
  if (actor.role !== Role.ADMIN && before.workerId !== actor.id) {
    throw forbidden('Bu çatdırılmanı yalnız onun işçisi və ya administrator təsdiqləyə bilər.');
  }
  if (before.status === DeliveryStatus.CANCELLED) {
    throw badRequest('Ləğv edilmiş çatdırılma təsdiqlənə bilməz.');
  }
  // Idempotent: a second click (or a retry of the same request) returns the
  // already-confirmed delivery instead of deducting the bottles twice.
  if (before.confirmedAt) {
    return { delivery: serializeDelivery(before as never), duplicate: true };
  }

  const note = input.note?.trim() || null;
  const stock = { before: 0, after: 0, moved: false };

  const result = await prisma.$transaction(async (tx) => {
    // Atomic claim. Only one confirmation may pass from pending to confirmed;
    // the inventory leg below is part of the SAME transaction, so if there is
    // not enough stock the claim is rolled back and the row stays pending.
    const claimed = await tx.delivery.updateMany({
      where: { id, confirmedAt: null, status: { not: DeliveryStatus.CANCELLED } },
      data: { confirmedAt: new Date(), confirmedById: actor.id, confirmationNote: note },
    });

    if (claimed.count === 0) {
      const current = await tx.delivery.findUniqueOrThrow({ where: { id }, include: DELIVERY_RELATIONS });
      if (current.confirmedAt) {
        // A concurrent request won the race. Its stock movement is the only one.
        return { delivery: serializeDelivery(current as never), duplicate: true };
      }
      throw badRequest('Çatdırılma təsdiqlənə bilməz.');
    }

    // Move the bottles out of the worker's hands exactly once.
    //
    // A row recorded by the pre-confirmation build already has its stock leg.
    // The migration marks those rows confirmed, but a row created between the
    // migration and the new build is still pending with its bottles already
    // gone. Trusting the ledger here instead of the flag makes both paths safe:
    // if an OUT_DELIVERY leg exists, confirming only marks the row and never
    // deducts a second time.
    const alreadyOut = await tx.inventoryTransaction.findFirst({
      where: { deliveryId: id, type: 'OUT_DELIVERY' },
      orderBy: { occurredAt: 'asc' },
    });

    if (alreadyOut) {
      stock.before = alreadyOut.beforeBalance ?? 0;
      stock.after = alreadyOut.afterBalance ?? 0;
      stock.moved = false;
    } else {
      const applied = await applyInventoryTx(tx, {
        reference: `delivery:confirm:${id}`,
        type: 'OUT_DELIVERY',
        waterType: before.waterType,
        bottleCount: before.bottleCount,
        balanceKey: workerKey(before.workerId, before.waterType),
        direction: -1,
        workerId: before.workerId,
        deliveryId: id,
        note: `Çatdırılma təsdiqləndi #${id.slice(0, 8)}`,
        occurredAt: new Date(),
        createdById: actor.id,
      });
      stock.before = applied.beforeBalance;
      stock.after = applied.newBalance;
      stock.moved = !applied.duplicate;
    }

    const row = await tx.delivery.findUniqueOrThrow({ where: { id }, include: DELIVERY_RELATIONS });
    return { delivery: serializeDelivery(row as never), duplicate: false };
  });

  if (!result.duplicate) {
    await audit({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'delivery.confirmed',
      entityType: 'delivery',
      entityId: id,
      before: serializeDelivery(before as never),
      after: result.delivery,
      meta: { note, bottleCount: before.bottleCount, waterType: before.waterType },
      req,
    });

    if (stock.moved) {
      await createNotification({
        userId: actor.id,
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: 'OUT_DELIVERY',
        waterType: before.waterType,
        bottleCount: before.bottleCount,
        beforeBalance: stock.before,
        afterBalance: stock.after,
        note: `Çatdırılma təsdiqləndi #${id.slice(0, 8)}`,
        relatedId: id,
      });
    }
  }

  return result;
}

export async function cancelDelivery(id: string, reason: string, actor: Actor, req?: never) {
  if (actor.role !== Role.ADMIN) throw forbidden('Yalnız administrator çatdırılmanı ləğv edə bilər.');

  const beforeRow = await prisma.delivery.findUnique({ where: { id } });
  if (!beforeRow) throw notFound('Çatdırılma tapılmadı.');

  // Filled inside the transaction, read after commit: the notification must
  // only exist if the cancellation really moved bottles.
  const stock = { after: null as number | null };

  return prisma.$transaction(async (tx) => {
    const delivery = await tx.delivery.findUnique({ where: { id } });
    if (!delivery) throw notFound('Çatdırılma tapılmadı.');
    if (delivery.status === DeliveryStatus.CANCELLED) {
      return serializeDelivery(delivery as never);
    }

    if (delivery.paidAmount.greaterThan(0)) {
      throw new AppError(
        409,
        'Ödəniş alınmış çatdırılma ləğv edilə bilməz. Əvvəlcə ödənişi geri qaytarın (void).',
        'HAS_PAYMENTS',
      );
    }

    // Only a delivery whose bottles actually left returns them. `confirmedAt`
    // covers the normal flow; the ledger covers a legacy pending row (created
    // by the pre-confirmation build) whose stock leg exists but whose flag is
    // still null. Cancelling such a row must restore the bottles, otherwise
    // they would be lost. A pending row with no ledger leg returns nothing.
    const outLeg = await tx.inventoryTransaction.findFirst({
      where: { deliveryId: delivery.id, type: 'OUT_DELIVERY' },
    });
    const returnLeg = await tx.inventoryTransaction.findFirst({
      where: { deliveryId: delivery.id, type: 'RETURN_TO_STOCK' },
    });

    if (delivery.confirmedAt || (outLeg && !returnLeg)) {
      const applied = await applyInventoryTx(tx, {
        reference: `delivery:cancel:${delivery.id}`,
        type: 'RETURN_TO_STOCK',
        waterType: delivery.waterType,
        bottleCount: delivery.bottleCount,
        balanceKey: workerKey(delivery.workerId, delivery.waterType),
        direction: 1,
        workerId: delivery.workerId,
        deliveryId: delivery.id,
        note: `Çatdırılma ləğv edildi: ${reason}`,
        createdById: actor.id,
      });
      stock.after = applied.newBalance;
    }

    const cancelled = await tx.delivery.update({
      where: { id },
      data: {
        status: DeliveryStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelledById: actor.id,
        cancelReason: reason,
        debtAmount: new Prisma.Decimal(0),
      },
    });

    return serializeDelivery(cancelled as never);
  }).then(async (serialized) => {
    // Audit after commit so the log can never claim a change that rolled back.
    await audit({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'delivery.cancelled',
      entityType: 'delivery',
      entityId: id,
      before: serializeDelivery(beforeRow as never),
      after: serialized,
      meta: { reason },
      req,
    });

    if (stock.after !== null) {
      await createNotification({
        userId: actor.id,
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: 'RETURN_TO_STOCK',
        waterType: beforeRow.waterType,
        bottleCount: beforeRow.bottleCount,
        // The bottles came back to the worker, so the balance rose by the count.
        beforeBalance: stock.after - beforeRow.bottleCount,
        afterBalance: stock.after,
        note: `Çatdırılma ləğv edildi: ${reason}`,
        relatedId: id,
      });
    }
    return serialized;
  });
}

export async function updateDelivery(
  id: string,
  patch: {
    address?: string;
    note?: string;
    bottleCount?: number;
    unitPrice?: string | number;
    /** The money the admin says was actually collected. See below. */
    paidAmount?: string | number;
    /** Optional. The ledger keys the correction; a reason is a courtesy. */
    reason?: string;
  },
  actor: Actor,
  req?: never,
) {
  if (actor.role !== Role.ADMIN) throw forbidden('Yalnız administrator çatdırılmanı redaktə edə bilər.');

  const before = await prisma.delivery.findUnique({ where: { id } });
  if (!before) throw notFound('Çatdırılma tapılmadı.');
  if (before.status === DeliveryStatus.CANCELLED) throw badRequest('Ləğv edilmiş çatdırılma dəyişdirilə bilməz.');

  const reason = patch.reason?.trim() ?? '';
  const requestedUnitPrice =
    patch.unitPrice !== undefined ? round2(new Prisma.Decimal(patch.unitPrice)) : null;
  if (requestedUnitPrice && requestedUnitPrice.isNegative()) {
    throw badRequest('Qiymət negatif ola bilməz.');
  }
  const priceChanged = requestedUnitPrice !== null && !requestedUnitPrice.equals(before.unitPrice);
  // Every price change must state why it happened. Other edits (note, address)
  // and a payment-only correction keep the reason optional as before.
  if (priceChanged && reason.length < 3) {
    throw badRequest('Qiymət dəyişikliyinin səbəbi ən azı 3 simvol olmalıdır.');
  }

  const isConfirmed = before.confirmedAt != null;

  // Money may not be attached to a delivery that the balance has not accepted
  // yet: otherwise revenue would appear for a row whose stock never moved.
  if (patch.paidAmount !== undefined && !isConfirmed) {
    throw badRequest(
      'Təsdiqlənməmiş çatdırılma üçün ödəniş düzəlişi edilə bilməz. Əvvəlcə çatdırılmanı təsdiqləyin.',
    );
  }

  // Filled inside the transaction when bottles actually move; read after commit.
  const stock = { after: null as number | null };
  const appliedDelta =
    patch.bottleCount !== undefined && patch.bottleCount !== before.bottleCount
      ? patch.bottleCount - before.bottleCount
      : 0;

  return prisma.$transaction(async (tx) => {
    const data: Prisma.DeliveryUpdateInput = { address: patch.address ?? before.address, note: patch.note ?? before.note };

    if (requestedUnitPrice !== null) {
      data.unitPrice = requestedUnitPrice;
    }

    let bottleDelta = 0;
    if (patch.bottleCount !== undefined && patch.bottleCount !== before.bottleCount) {
      if (!Number.isInteger(patch.bottleCount) || patch.bottleCount <= 0) {
        throw badRequest('Bidon sayı müsbət tam ədəd olmalıdır.');
      }
      data.bottleCount = patch.bottleCount;
      bottleDelta = patch.bottleCount - before.bottleCount;
    }

    // NOTE: the owning worker is intentionally immutable. Reassigning it would
    // misattribute both the stock movement and the collected cash, so an admin
    // must cancel and re-record instead.

    // Resolve from the local values rather than the loose update-input type.
    const finalUnitPrice =
      requestedUnitPrice !== null ? requestedUnitPrice : before.unitPrice;
    const finalBottleCount = patch.bottleCount ?? before.bottleCount;
    const finalTotal = round2(finalUnitPrice.mul(finalBottleCount));
    if (priceChanged && patch.paidAmount === undefined && finalTotal.lessThan(before.paidAmount)) {
      throw badRequest(
        `Yeni qiymət üzrə ümumi məbləğ artıq ödənilmiş məbləğdən (${before.paidAmount.toFixed(2)} AZN) az ola bilməz.`,
      );
    }
    data.totalAmount = finalTotal;

    // debt_amount must move in the SAME statement as total_amount. The table
    // carries `CHECK (debt_amount = total_amount - paid_amount)` and checks
    // that status agrees with the money, so updating only the total leaves the
    // row momentarily inconsistent and PostgreSQL rejects it. When the new
    // total drops below the already recorded paidAmount (only possible when
    // this same request also supplies a corrected paidAmount), the claim uses
    // min(old paid, new total) as a consistent provisional value; the payment
    // ledger correction below and recalcDelivery then write the final figures.
    const provisionalPaid = before.paidAmount.greaterThan(finalTotal)
      ? finalTotal
      : before.paidAmount;
    if (!finalTotal.equals(before.totalAmount) || !provisionalPaid.equals(before.paidAmount)) {
      data.debtAmount = finalTotal.minus(provisionalPaid);
      data.status = statusForAmounts(finalTotal, provisionalPaid);
      if (!provisionalPaid.equals(before.paidAmount)) {
        data.paidAmount = provisionalPaid;
      }
    }

    // Claim the row first with an optimistic check on bottleCount. If a second
    // admin saved the same delivery between the read above and here, this hits
    // zero rows, so we abort BEFORE moving any bottles. Without it, two
    // concurrent edits carrying the same delta would deduct twice while the
    // delivery only moved once.
    const claimed = await tx.delivery.updateMany({
      where: {
        id,
        bottleCount: before.bottleCount,
        ...(requestedUnitPrice !== null ? { unitPrice: before.unitPrice } : {}),
      },
      data,
    });
    if (claimed.count === 0) {
      throw new AppError(
        409,
        'Çatdırılma bu arada başqa istifadəçi tərəfindən dəyişdirildi. Yenidən yoxlayın.',
        'CONCURRENT_UPDATE',
      );
    }

    // Every actual price change is preserved in the append-only history with
    // its old/new price, mandatory reason, actor and exact time.
    let priceChangeId: string | null = null;
    if (priceChanged) {
      const change = await tx.deliveryPriceHistory.create({
        data: {
          deliveryId: id,
          oldPrice: before.unitPrice,
          newPrice: finalUnitPrice,
          reason,
          changedById: actor.id,
          idempotencyKey: `delivery:admin-price:${id}:${newIdempotencyKey()}`,
        },
        select: { id: true },
      });
      priceChangeId = change.id;
    }

    if (bottleDelta > 0 && isConfirmed) {
      const applied = await applyInventoryTx(tx, {
        // A fresh reference per actual movement: a revisiting edit such as
        // 10 -> 12 -> 14 -> 12 -> 14 must still move bottles on the last step.
        // A retry of the same request sees the new count already saved, so its
        // delta is zero and no second movement is written.
        reference: `delivery:adjust-up:${id}:${newIdempotencyKey()}`,
        type: 'OUT_DELIVERY',
        waterType: before.waterType,
        bottleCount: bottleDelta,
        balanceKey: workerKey(before.workerId, before.waterType),
        direction: -1,
        workerId: before.workerId,
        deliveryId: id,
        note: 'Administrator tərəfindən bidon sayı artırıldı',
        createdById: actor.id,
      });
      stock.after = applied.newBalance;
    } else if (bottleDelta < 0 && isConfirmed) {
      const applied = await applyInventoryTx(tx, {
        reference: `delivery:adjust-down:${id}:${newIdempotencyKey()}`,
        type: 'RETURN_TO_STOCK',
        waterType: before.waterType,
        bottleCount: Math.abs(bottleDelta),
        balanceKey: workerKey(before.workerId, before.waterType),
        direction: 1,
        workerId: before.workerId,
        deliveryId: id,
        note: 'Administrator tərəfindən bidon sayı azaldıldı',
        createdById: actor.id,
      });
      stock.after = applied.newBalance;
    }

    let updated = await recalcDelivery(tx, id);

    // ---- the admin states how much was actually collected -------------------
    // This writes a real payment row rather than editing `paidAmount`, so the
    // money ledger stays the single source of truth and revenue keeps meaning
    // "cash that arrived". Setting a different figure voids the previous entry
    // and records the correction with the admin's reason attached, which is
    // what makes the change auditable instead of a silent number edit.
    if (patch.paidAmount !== undefined) {
      const target = round2(new Prisma.Decimal(patch.paidAmount));
      if (target.isNegative()) throw badRequest('Ödənilən məbləğ negatif ola bilməz.');
      if (target.greaterThan(updated.totalAmount)) {
        throw badRequest(
          `Ödənilən məbləğ ümumi məbləğdən (${updated.totalAmount.toFixed(2)}) çox ola bilməz.`,
        );
      }

      const existing = await tx.payment.findMany({ where: { deliveryId: id, voidedAt: null } });
      const nowPaid = existing.reduce((sum, p) => sum.plus(p.amount), new Prisma.Decimal(0));
      // A blank reason is fine for a payment-only correction; the ledger
      // already says who changed what and when. Price changes above require
      // the reason because they are recorded in the price history.
      const paymentReason = reason || 'Qiymət / ödəniş düzəlişi';

      if (!target.equals(nowPaid)) {
        for (const p of existing) {
          const voided = await tx.payment.update({
            where: { id: p.id },
            data: { voidedAt: new Date(), voidedById: actor.id, voidReason: paymentReason },
            select: { id: true, method: true, amount: true, deliveryId: true, customerId: true },
          });
          await restoreDepositForVoidedPayment(tx, voided, actor, paymentReason);
        }
        if (target.greaterThan(0)) {
          await tx.payment.create({
            data: {
              // The delivery id plus the new amount makes a retry of this exact
              // correction a no-op rather than a second payment.
              idempotencyKey: `delivery:paid:${id}:${target.toFixed(2)}`,
              deliveryId: id,
              customerId: before.customerId,
              workerId: before.workerId,
              amount: target,
              method: PaymentMethod.CASH,
              paidAt: new Date(),
              note: `Administrator tərəfindən düzəldildi: ${paymentReason}`,
              recordedById: actor.id,
            },
          });
        }
      }
      updated = await recalcDelivery(tx, id);
    }

    const serialized = serializeDelivery(updated as never);

    await audit({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: patch.paidAmount !== undefined ? 'delivery.payment_corrected' : 'delivery.updated',
      entityType: 'delivery',
      entityId: id,
      before: serializeDelivery(before as never),
      after: serialized,
      meta: {
        reason: reason || null,
        bottleDelta,
        paidAmountSet: patch.paidAmount,
        priceChangeId,
        ...(priceChanged && requestedUnitPrice
          ? {
              oldUnitPrice: before.unitPrice.toFixed(2),
              newUnitPrice: requestedUnitPrice.toFixed(2),
            }
          : {}),
      },
      req,
    });
    return serialized;
  }).then(async (serialized) => {
    // A bottle-count correction moves bottles into or out of the worker's
    // hands. The admin watching the warehouse sees that movement like any
    // other, with the balance before and after it.
    if (stock.after !== null && appliedDelta !== 0) {
      await createNotification({
        userId: actor.id,
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.role,
        action: appliedDelta > 0 ? 'OUT_DELIVERY' : 'RETURN_TO_STOCK',
        waterType: before.waterType,
        bottleCount: Math.abs(appliedDelta),
        beforeBalance: (stock.after as number) + appliedDelta,
        afterBalance: stock.after as number,
        note:
          appliedDelta > 0
            ? 'Çatdırılma bidon sayı artırıldı'
            : 'Çatdırılma bidon sayı azaldıldı',
        relatedId: id,
      });
    }
    return serialized;
  });
}

/**
 * Change a delivery's per-bottle price (worker on their own delivery, or an
 * admin on any delivery). The mandatory reason and old/new price are stored in
 * the append-only `delivery_price_history`; totalAmount, debt and status are
 * recalculated in the same transaction from the payment ledger.
 *
 * `idempotencyKey` makes a retry of the same request return the already
 * recorded result instead of writing a second price change.
 */
export async function changeDeliveryPrice(
  id: string,
  input: { unitPrice: string | number; reason: string; idempotencyKey: string },
  actor: Actor,
  req?: never,
) {
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw badRequest('Qiymət dəyişikliyinin səbəbi ən azı 3 simvol olmalıdır.');
  }

  let requestedPrice: Prisma.Decimal;
  try {
    requestedPrice = round2(new Prisma.Decimal(input.unitPrice));
  } catch {
    throw badRequest('Qiymət düzgün yazılmalıdır.');
  }
  if (!requestedPrice.isFinite() || requestedPrice.isNegative()) {
    throw badRequest('Qiymət mənfi ola bilməz.');
  }
  if (requestedPrice.greaterThan(1_000_000)) {
    throw badRequest('Qiymət çox böyükdür.');
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.delivery.findUnique({ where: { id } });
    if (!current) throw notFound('Çatdırılma tapılmadı.');

    if (actor.role !== Role.ADMIN && current.workerId !== actor.id) {
      throw forbidden('Yalnız çatdırılmanın işçisi və ya administrator qiyməti dəyişə bilər.');
    }

    // Retry of the same request: return the existing state, never double-apply.
    const existingChange = await tx.deliveryPriceHistory.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { changedBy: { select: { id: true, fullName: true, username: true, role: true } } },
    });
    if (existingChange) {
      if (existingChange.deliveryId !== id) {
        throw conflict('Bu əməliyyat açarı başqa çatdırılmaya aiddir.');
      }
      const already = await tx.delivery.findUniqueOrThrow({
        where: { id },
        include: DELIVERY_RELATIONS,
      });
      return {
        delivery: serializeDelivery(already as never),
        priceChange: serializeDeliveryPriceHistory(existingChange as never),
        duplicate: true,
        before: null as ReturnType<typeof serializeDelivery> | null,
        oldPrice: existingChange.oldPrice,
        newPrice: existingChange.newPrice,
      };
    }

    if (current.status === DeliveryStatus.CANCELLED) {
      throw badRequest('Ləğv edilmiş çatdırılmanın qiyməti dəyişdirilə bilməz.');
    }
    if (current.unitPrice.equals(requestedPrice)) {
      throw badRequest('Yeni qiymət mövcud qiymətlə eynidir.');
    }

    const newTotal = round2(requestedPrice.mul(current.bottleCount));
    if (newTotal.lessThan(current.paidAmount)) {
      throw badRequest(
        `Yeni qiymət üzrə ümumi məbləğ artıq ödənilmiş məbləğdən (${current.paidAmount.toFixed(2)} AZN) az ola bilməz.`,
      );
    }

    // Optimistic claim on the price we read: if another price change won the
    // race, abort instead of writing a history row with a stale oldPrice.
    const claimed = await tx.delivery.updateMany({
      where: { id, status: { not: DeliveryStatus.CANCELLED }, unitPrice: current.unitPrice },
      data: {
        unitPrice: requestedPrice,
        totalAmount: newTotal,
        debtAmount: newTotal.minus(current.paidAmount),
        status: statusForAmounts(newTotal, current.paidAmount),
      },
    });
    if (claimed.count === 0) {
      throw new AppError(
        409,
        'Çatdırılma bu arada başqa istifadəçi tərəfindən dəyişdirildi. Yenidən yoxlayın.',
        'CONCURRENT_UPDATE',
      );
    }

    const history = await tx.deliveryPriceHistory.create({
      data: {
        deliveryId: id,
        oldPrice: current.unitPrice,
        newPrice: requestedPrice,
        reason,
        changedById: actor.id,
        idempotencyKey: input.idempotencyKey,
      },
      include: { changedBy: { select: { id: true, fullName: true, username: true, role: true } } },
    });

    // Re-derive paid/debt/status from the actual payment ledger so setting a
    // new price can never leave the delivery half-updated.
    await recalcDelivery(tx, id);
    const updated = await tx.delivery.findUniqueOrThrow({
      where: { id },
      include: DELIVERY_RELATIONS,
    });

    return {
      delivery: serializeDelivery(updated as never),
      priceChange: serializeDeliveryPriceHistory(history as never),
      duplicate: false,
      before: serializeDelivery(current as never) as ReturnType<typeof serializeDelivery> | null,
      oldPrice: current.unitPrice,
      newPrice: requestedPrice,
    };
  });

  if (!result.duplicate) {
    await audit({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'delivery.price_changed',
      entityType: 'delivery',
      entityId: id,
      before: result.before,
      after: result.delivery,
      meta: {
        priceChangeId: result.priceChange.id,
        oldPrice: result.oldPrice.toFixed(2),
        newPrice: result.newPrice.toFixed(2),
        reason,
      },
      req,
    });

    await createNotification({
      userId: actor.id,
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      kind: 'DELIVERY',
      action: 'DELIVERY_PRICE_CHANGED',
      title: 'Çatdırılma qiyməti dəyişdirildi',
      message:
        `${actor.fullName} ${(result.delivery as { customerName?: string | null }).customerName || 'çatdırılmanın'} ` +
        `qiymətini ${result.oldPrice.toFixed(2)} AZN-dən ${result.newPrice.toFixed(2)} AZN-ə dəyişdi. ` +
        `Səbəb: ${reason}`,
      note: reason,
      relatedId: id,
    });
  }

  return result;
}

/**
 * Admin-only list of every delivery price change, newest first, with filters
 * for the delivery, worker, actor, reason/customer/worker text and date range.
 */
export async function listDeliveryPriceHistory(
  query: {
    deliveryId?: string;
    workerId?: string;
    changedById?: string;
    search?: string;
    preset?: DateRangePreset;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  },
  actor: Actor,
) {
  if (actor.role !== Role.ADMIN) {
    throw forbidden('Çatdırılma qiymət tarixçəsini yalnız administrator görə bilər.');
  }

  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 25));
  const { start, end } = resolveRange(
    query.preset,
    query.from ? new Date(query.from) : null,
    query.to ? new Date(query.to) : null,
  );
  const search = query.search?.trim();

  const where: Prisma.DeliveryPriceHistoryWhereInput = {
    ...(query.deliveryId ? { deliveryId: query.deliveryId } : {}),
    ...(query.changedById ? { changedById: query.changedById } : {}),
    ...(query.workerId ? { delivery: { workerId: query.workerId } } : {}),
    ...(start || end
      ? { changedAt: { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) } }
      : {}),
    ...(search
      ? {
          OR: [
            { reason: { contains: search, mode: 'insensitive' } },
            { delivery: { address: { contains: search, mode: 'insensitive' } } },
            { delivery: { customer: { name: { contains: search, mode: 'insensitive' } } } },
            { changedBy: { fullName: { contains: search, mode: 'insensitive' } } },
            { changedBy: { username: { contains: search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.deliveryPriceHistory.findMany({
      where,
      orderBy: { changedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        changedBy: { select: { id: true, fullName: true, username: true, role: true } },
        delivery: {
          select: {
            id: true,
            address: true,
            waterType: true,
            bottleCount: true,
            unitPrice: true,
            customer: { select: { name: true } },
            worker: { select: { id: true, fullName: true, username: true } },
          },
        },
      },
    }),
    prisma.deliveryPriceHistory.count({ where }),
  ]);

  return paginate(rows.map((row) => serializeDeliveryPriceHistory(row as never)), total, page, pageSize);
}
