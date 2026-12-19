import { DepositTxType, OrderStatus, PaymentMethod, Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { money, moneyOut, round2 } from '../common/utils/money';
import { audit } from '../common/utils/audit';
import { createNotification } from '../notifications/notification.service';
import { recalcDelivery, type Actor } from '../deliveries/delivery.service';

export interface OrderDepositResult {
  applied: number;
  paymentId: string | null;
  depositBalanceAfter: number | null;
  duplicate: boolean;
}

const NONE: OrderDepositResult = { applied: 0, paymentId: null, depositBalanceAfter: null, duplicate: false };

/**
 * Settles a delivered order from the customer's deposit, when the admin chose
 * `useDeposit` on the order.
 *
 * - Only the water type's own deposit bucket is used (never Filtr money for a
 *   Bulaq order), and only up to what is actually held there.
 * - The applied amount is min(deposit balance, remaining delivery debt), so a
 *   partial deposit leaves the rest as normal debt and never overpays.
 * - Two rows are written in one transaction: a `Payment` with method DEPOSIT
 *   (the money is revenue at this point) and a negative `DEPOSIT_USE` ledger
 *   row (the customer's deposit shrinks by the same amount).
 * - Both rows use deterministic keys (`order-deposit:<orderId>`), so a double
 *   tap or a retry after a dropped response can never apply the deposit twice.
 */
export async function applyOrderDeposit(
  orderId: string,
  actor: Actor,
  req?: never,
): Promise<OrderDepositResult> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return NONE;
  if (!order.useDeposit || !order.customerId || order.status !== OrderStatus.DELIVERED || !order.deliveryId) {
    return NONE;
  }
  if (order.depositApplied.greaterThan(0)) return NONE;

  const deliveryId = order.deliveryId;
  const customerId = order.customerId;
  const paymentKey = `order-deposit:${order.id}`;

  const already = await prisma.payment.findUnique({ where: { idempotencyKey: paymentKey } });
  if (already) {
    return { applied: Number(already.amount), paymentId: already.id, depositBalanceAfter: null, duplicate: true };
  }

  let outcome: OrderDepositResult = NONE;
  let waterType = order.waterType;
  let orderIdForNote = order.id;
  let adminId = order.createdById;

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      outcome = await prisma.$transaction(
        async (tx) => {
          const existing = await tx.payment.findUnique({ where: { idempotencyKey: paymentKey } });
          if (existing) {
            return { applied: Number(existing.amount), paymentId: existing.id, depositBalanceAfter: null, duplicate: true };
          }

          const freshOrder = await tx.order.findUnique({ where: { id: order.id } });
          if (!freshOrder || freshOrder.depositApplied.greaterThan(0) || freshOrder.status !== OrderStatus.DELIVERED) {
            return NONE;
          }

          const delivery = await tx.delivery.findUnique({ where: { id: deliveryId } });
          if (!delivery || delivery.status === 'CANCELLED' || !delivery.confirmedAt) return NONE;

          const outstanding = round2(delivery.totalAmount.minus(delivery.paidAmount));
          if (!outstanding.greaterThan(0)) return NONE;

          waterType = delivery.waterType;
          orderIdForNote = freshOrder.id;
          adminId = freshOrder.createdById;

          const typeAgg = await tx.customerDeposit.aggregate({
            where: { customerId, waterType },
            _sum: { amount: true },
          });
          const available = round2(money(typeAgg._sum.amount ?? 0));
          if (!available.greaterThan(0)) return NONE;

          const applied = round2(outstanding.lessThan(available) ? outstanding : available);
          if (!applied.greaterThan(0)) return NONE;

          const allAgg = await tx.customerDeposit.aggregate({
            where: { customerId },
            _sum: { amount: true, bottleCount: true },
          });
          const beforeAll = round2(money(allAgg._sum.amount ?? 0));
          const bottles = allAgg._sum.bottleCount ?? 0;
          const afterAll = round2(beforeAll.minus(applied));
          if (afterAll.isNegative()) {
            // Serialisable isolation should prevent this; never write a
            // negative balance even if something unexpected slips through.
            return NONE;
          }

          await tx.customerDeposit.create({
            data: {
              idempotencyKey: paymentKey,
              customerId,
              type: DepositTxType.DEPOSIT_USE,
              waterType,
              amount: applied.neg(),
              bottleCount: 0,
              balanceAfter: afterAll,
              bottleBalanceAfter: bottles,
              note: `Sifariş #${freshOrder.id} üçün depozitdən istifadə`,
              occurredAt: new Date(),
              createdById: adminId,
            },
          });

          const payment = await tx.payment.create({
            data: {
              idempotencyKey: paymentKey,
              deliveryId,
              customerId,
              workerId: delivery.workerId,
              amount: applied,
              method: PaymentMethod.DEPOSIT,
              paidAt: new Date(),
              note: `Sifariş #${freshOrder.id} — müştəri depozitindən`,
              recordedById: adminId,
            },
          });

          await tx.order.update({
            where: { id: freshOrder.id },
            data: { depositApplied: applied },
          });

          await recalcDelivery(tx, deliveryId);

          return {
            applied: moneyOut(applied),
            paymentId: payment.id,
            depositBalanceAfter: moneyOut(afterAll),
            duplicate: false,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      break;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'P2002') {
        const existing = await prisma.payment.findUnique({ where: { idempotencyKey: paymentKey } });
        if (existing) {
          return { applied: Number(existing.amount), paymentId: existing.id, depositBalanceAfter: null, duplicate: true };
        }
      }
      if (code !== 'P2034' && code !== 'P2028') throw err;
      if (attempt === 3) throw err;
    }
  }

  if (outcome.applied > 0 && !outcome.duplicate) {
    await audit({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      action: 'order.deposit_used',
      entityType: 'order',
      entityId: orderIdForNote,
      meta: {
        applied: outcome.applied,
        paymentId: outcome.paymentId,
        waterType,
        depositBalanceAfter: outcome.depositBalanceAfter,
      },
      req,
    });

    await createNotification({
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      kind: 'DEPOSIT',
      action: 'DEPOSIT_USED',
      title: 'Sifariş depozitdən ödənildi',
      message:
        `Sifariş #${orderIdForNote.slice(0, 8)} üçün depozitdən ${outcome.applied.toFixed(2)} AZN istifadə edildi. ` +
        `Depozit qalığı: ${(outcome.depositBalanceAfter ?? 0).toFixed(2)} AZN.`,
      waterType,
      bottleCount: 0,
      note: `order:${orderIdForNote}`,
      relatedId: outcome.paymentId,
    });
  }

  return outcome;
}
