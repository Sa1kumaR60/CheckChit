import { Capacitor } from '@capacitor/core';

// Receipt fields must not inject new lines or other control characters.
// eslint-disable-next-line no-control-regex
const line = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500);

export function directPayoutReceipt(receipt) {
  if (!Number.isSafeInteger(Number(receipt?.disbursement_id)) || Number(receipt.disbursement_id) < 1 ||
    !Number.isFinite(Number(receipt?.amount)) || Number(receipt.amount) < 0) {
    throw new Error('This payout receipt cannot be exported.');
  }
  return [
    'Checkchit — Direct Payout Receipt',
    `Receipt: ${line(receipt.receipt_number || `PAYRCPT-${receipt.disbursement_id}`)}`,
    `Disbursement: #${Number(receipt.disbursement_id)}`,
    `Group: ${line(receipt.group_name)} (#${Number(receipt.chit_id)})`,
    `Source Type: ${line(receipt.payout_source_type)}`,
    `Recipient: ${line(receipt.recipient_name)}`,
    `Organizer: ${line(receipt.organizer_name)}`,
    `Method: ${line(receipt.payment_method)}`,
    `Reference: ${line(receipt.reference_number || 'CASH_HANDOVER')}`,
    `Amount: INR ${Number(receipt.amount).toFixed(2)}`,
    `Payment Date: ${line(receipt.payment_date)}`,
    `Status: ${line(receipt.status)}`,
    '',
    'This records a verified direct group payout.',
  ].join('\n');
}

export async function exportDirectPayoutReceipt(receipt, { share = false } = {}) {
  const text = directPayoutReceipt(receipt);
  const name = `checkchit-payout-${Number(receipt.disbursement_id)}.txt`;
  if (Capacitor.isNativePlatform()) {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const path = `payout-receipt-${crypto.randomUUID()}/${name}`;
    await Filesystem.writeFile({ path, data: text, directory: Directory.Cache, encoding: Encoding.UTF8, recursive: true });
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
    await Share.share({ title: 'Checkchit Direct Payout Receipt', files: [uri], dialogTitle: 'Save or share payout receipt' });
    return;
  }
  const file = new File([text], name, { type: 'text/plain;charset=utf-8' });
  if (share && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ title: 'Checkchit Direct Payout Receipt', files: [file] });
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
