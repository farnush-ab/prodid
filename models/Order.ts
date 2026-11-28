import { Schema, model, models, type Model, type Types } from "mongoose";
import type { DeliveryDay, DeliverySlot, OrderStatus, PayMethod, PayStatus } from "@/lib/order";
import type { OrderCoupon } from "@/lib/coupon";
import type { SaladOrderLine } from "@/lib/salad-order";
import type { SaladWay } from "@/lib/salad";

export interface OrderItemDoc {
  productId: string;
  variantId?: string;
  variantLabel?: string;
  name: string;
  sale: "w" | "u";
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

/** هر بار رفتن به درگاه یک تلاش است؛ transid قبلی گم نمی‌شود تا اگر کاربر
    بعدا همان تراکنش قدیمی را پرداخت کرد، باز هم به همین سفارش برسد. */
export interface PayAttemptDoc {
  transid: string;
  /** مبلغی که سرور هنگام ساخت تراکنش فرستاده (تومان) — تایید با همین مبلغ انجام می‌شود */
  amount: number;
  sandbox: boolean;
  status: "pending" | "paid" | "failed";
  trackingNumber: string;
  error: string;
  createdAt: Date;
}

export interface OrderDoc {
  orderNo: string;
  viewToken: string;
  userId?: Types.ObjectId | null;
  customer: { name: string; phone: string; address: string };
  items: OrderItemDoc[];
  notes: string;
  day: DeliveryDay;
  slot: DeliverySlot;
  paymentMethod: PayMethod;
  paymentStatus: PayStatus;
  status: OrderStatus;
  estimatedTotal: number;
  finalTotal: number | null;
  deliveryFee: number | null;
  hasWeightItems: boolean;
  coupon: OrderCoupon | null;
  /* سفارش سالاد بار در همین مجموعه ذخیره می‌شود: kind آن را از سفارش
     فروشگاه جدا می‌کند و بقیه فیلدها فقط برای سالاد معنی دارند. */
  kind: "shop" | "salad";
  salads: SaladOrderLine[];
  way: SaladWay | null;
  saladSlot: string;
  saladSlotLabel: string;
  // برای اتصال بعدی زرین‌پال
  zarinpalAuthority?: string;
  zarinpalRefId?: string;
  /** درگاهی که پرداخت آنلاین این سفارش با آن شروع شده */
  gateway?: "" | "zarinpal" | "aqayepardakht";
  /** شناسهٔ تراکنش آقای پرداخت (transid) */
  gatewayTransId?: string;
  /** کد رهگیری بانک برای پرداخت آنلاین (هر درگاهی) */
  payRef?: string;
  /** تلاش‌های پرداخت آقای پرداخت (جدیدترین آخر) */
  payAttempts: PayAttemptDoc[];
  /** زمان تایید سمت سرور پرداخت آنلاین */
  payVerifiedAt?: Date | null;
  /** مبلغی که از کیف پول برای این سفارش کسر شده (تومان) */
  walletUsed: number;
  /** اعتبار هدیه‌ای که بعد از تحویل به کیف پول رفته */
  cashback: number;
  /** مبلغی که از پرداخت آنلاینِ سفارش لغوشده به کیف پول برگشته */
  refundedToWallet: number;
  createdAt: Date;
  updatedAt: Date;
}

const OrderItemSchema = new Schema<OrderItemDoc>(
  {
    productId: { type: String, required: true },
    variantId: { type: String },
    variantLabel: { type: String },
    name: { type: String, required: true },
    sale: { type: String, enum: ["w", "u"], required: true },
    qty: { type: Number, required: true },
    unitPrice: { type: Number, required: true },
    lineTotal: { type: Number, required: true },
  },
  { _id: false }
);

const PayAttemptSchema = new Schema<PayAttemptDoc>(
  {
    transid: { type: String, required: true },
    amount: { type: Number, required: true },
    sandbox: { type: Boolean, default: false },
    status: { type: String, enum: ["pending", "paid", "failed"], default: "pending" },
    trackingNumber: { type: String, default: "" },
    error: { type: String, default: "" },
    createdAt: { type: Date, default: () => new Date() },
  },
  { _id: false }
);

const OrderSchema = new Schema<OrderDoc>(
  {
    orderNo: { type: String, required: true, unique: true, index: true },
    viewToken: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    customer: {
      name: { type: String, required: true },
      phone: { type: String, required: true, index: true },
      address: { type: String, required: true },
    },
    items: { type: [OrderItemSchema], required: true },
    notes: { type: String, default: "" },
    day: { type: String, enum: ["today", "tomorrow"], required: true },
    slot: { type: String, enum: ["9-12", "12-15", "15-18", "18-21"], required: true },
    paymentMethod: { type: String, enum: ["card", "cod", "online", "wallet"], required: true },
    paymentStatus: { type: String, enum: ["unpaid", "paid", "failed"], default: "unpaid" },
    status: {
      type: String,
      enum: ["pending", "confirmed", "preparing", "delivering", "delivered", "cancelled"],
      default: "pending",
      index: true,
    },
    estimatedTotal: { type: Number, required: true },
    finalTotal: { type: Number, default: null },
    deliveryFee: { type: Number, default: null },
    hasWeightItems: { type: Boolean, default: false },
    coupon: { type: Schema.Types.Mixed, default: null },
    kind: { type: String, enum: ["shop", "salad"], default: "shop", index: true },
    salads: { type: Schema.Types.Mixed, default: [] },
    way: { type: String, enum: ["pickup", "delivery", null], default: null },
    saladSlot: { type: String, default: "" },
    saladSlotLabel: { type: String, default: "" },
    zarinpalAuthority: { type: String, default: "", index: true },
    zarinpalRefId: { type: String, default: "" },
    gateway: { type: String, default: "" },
    gatewayTransId: { type: String, default: "", index: true },
    payRef: { type: String, default: "" },
    payAttempts: { type: [PayAttemptSchema], default: [] },
    payVerifiedAt: { type: Date, default: null },
    walletUsed: { type: Number, default: 0 },
    cashback: { type: Number, default: 0 },
    refundedToWallet: { type: Number, default: 0 },
  },
  { timestamps: true }
);

OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ "payAttempts.transid": 1 });
OrderSchema.index({ "customer.phone": 1, createdAt: -1 });

export const Order: Model<OrderDoc> = (models.Order as Model<OrderDoc>) || model<OrderDoc>("Order", OrderSchema);
