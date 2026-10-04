const MAX_MONEY = 9999999999.99; // DECIMAL(12, 2) in the database.

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

// Parse decimal input without using floating-point multiplication for money.
const decimalUnits = (value, precision, label) => {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") {
    throw invalid(`${label} is required.`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw invalid(`${label} must be a finite, non-negative number.`);
  }
  // Number input can use scientific notation. Expand it before checking precision.
  const text = typeof value === "number" && /e/i.test(String(value))
    ? value.toFixed(precision + 1).replace(/0+$/, "").replace(/\.$/, "")
    : String(value).trim();
  const match = /^(?:\+)?(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) throw invalid(`${label} must be a decimal number.`);
  const fraction = (match[2] || "").replace(/0+$/, "");
  if (fraction.length > precision) {
    throw invalid(`${label} supports at most ${precision} decimal places.`);
  }
  const units = BigInt(match[1]) * (10n ** BigInt(precision))
    + BigInt(fraction.padEnd(precision, "0") || "0");
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid(`${label} is too large.`);
  return Number(units);
};

const toPaise = (value, label = "Amount") => {
  const units = decimalUnits(value, 2, label);
  if (units > Math.round(MAX_MONEY * 100)) throw invalid(`${label} is too large.`);
  return units;
};

const fromPaise = (value) => value / 100;

const normalizeCommission = ({ chitValue, type, value }) => {
  const chitPaise = toPaise(chitValue, "Total chit value");
  if (chitPaise <= 0) throw invalid("Total chit value must be greater than zero.");
  const normalizedType = String(type || "").toUpperCase();
  if (!["AMOUNT", "PERCENTAGE"].includes(normalizedType)) {
    throw invalid("Commission type must be AMOUNT or PERCENTAGE.");
  }

  let amountPaise;
  let normalizedValue;
  if (normalizedType === "PERCENTAGE") {
    const percentageUnits = decimalUnits(value, 8, "Commission percentage");
    const denominator = 10000000000n; // 100 percent, with eight decimal places.
    if (BigInt(percentageUnits) >= denominator) {
      throw invalid("Commission percentage must be less than 100%.");
    }
    amountPaise = Number(
      (BigInt(chitPaise) * BigInt(percentageUnits) + denominator / 2n) / denominator
    );
    normalizedValue = percentageUnits / 100000000;
  } else {
    amountPaise = toPaise(value, "Commission amount");
    normalizedValue = fromPaise(amountPaise);
  }
  if (amountPaise >= chitPaise) {
    throw invalid("Admin commission must be less than total chit value after rounding.");
  }
  return {
    type: normalizedType,
    value: normalizedValue,
    amount: fromPaise(amountPaise),
    rate: normalizedType === "PERCENTAGE" ? normalizedValue / 100 : amountPaise / chitPaise,
  };
};

module.exports = { normalizeCommission, toPaise, fromPaise };
