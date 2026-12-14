<?php
/**
 * READ-ONLY diagnostic: why does booking-deadlines.php defer ("deferred_payment") an inquiry instead of cancelling it?
 * Put this file in the same folder as booking-deadlines.php, then run (the number is the inquiry / lead_id):
 *   C:\xampp\php\php.exe C:\xampp\htdocs\customer-relationship-management-system\debug-deadline.php 6
 * It changes nothing. Delete it when you are done.
 */
require_once __DIR__ . '/booking-deadlines.php';

$iid = (int)($argv[1] ?? 0);
if ($iid <= 0) { echo "Usage: php debug-deadline.php <inquiry_id>\n"; exit(1); }
if (!isset($db)) { echo "\$db was not created.\n"; exit(1); }

echo "Server time (PHP): " . date('Y-m-d H:i:s') . "  (" . date_default_timezone_get() . ")\n";
echo "curl extension:    " . (function_exists('curl_init') ? 'yes' : 'NO  <-- enable extension=curl in C:\\xampp\\php\\php.ini') . "\n";

$cfgFile = __DIR__ . '/config.local.php';
$key = '';
if (is_file($cfgFile)) { $cfg = require $cfgFile; $key = trim((string)($cfg['xendit_secret_key'] ?? '')); unset($cfg); }
echo "config.local.php:  " . (is_file($cfgFile) ? 'found' : 'MISSING  <-- xenditInvoiceRead() cannot work without it') . "\n";
echo "xendit_secret_key: " . ($key === '' ? 'EMPTY  <-- problem' : (str_contains($key, 'PASTE_YOUR') ? 'still the PASTE_YOUR placeholder  <-- problem' : 'set (' . substr($key, 0, 12) . '...)')) . "\n\n";

$st = $db->prepare('SELECT id, inquiry_id, quotation_id, status, invoice_id, invoice_expires_at, created_at FROM xendit_payments WHERE inquiry_id = ? ORDER BY id');
$st->execute([$iid]);
$rows = $st->fetchAll();
if (!$rows) echo "No xendit_payments rows for inquiry $iid (so the Xendit check is not what blocks it).\n";

foreach ($rows as $r) {
    echo "xendit_payments #{$r['id']}: status={$r['status']}  invoice_id=" . ($r['invoice_id'] ?: 'NULL')
       . "  expires_at=" . ($r['invoice_expires_at'] ?: 'NULL') . "  created_at={$r['created_at']}\n";
    if ($r['status'] === 'pending') {
        $o = xenditResolvePaymentInvoice($r);
        echo "   Xendit lookup -> outcome={$o['outcome']}  xendit_status=" . ($o['status'] ?: '(none)') . "\n";
        if ($o['outcome'] === 'unknown') echo "   => lookup FAILED (no key / no curl / no internet / wrong key / HTTP error). The job refuses to cancel when it cannot verify.\n";
        if ($o['outcome'] === 'pending') echo "   => the invoice is STILL OPEN on Xendit, so it is not safe to cancel yet.\n";
        if (in_array($o['outcome'], ['unpaid_terminal', 'not_found'], true)) echo "   => this row would NOT block the cancellation.\n";
    } elseif (!in_array(strtolower($r['status']), ['expired', 'failed', 'canceled', 'cancelled', 'voided'], true)) {
        echo "   => status '{$r['status']}' blocks the automatic cancellation on purpose (a payment was received or needs a human to check).\n";
    }
}

$pk = quoteLeadPk($db);
$q = $db->prepare("SELECT q.quotation_id, q.status, q.version, q.sent_at, q.prepared_at, qv.valid_until, qv.valid_until_time, l.stage, l.event_date
                   FROM quotations q JOIN quotation_versions qv ON qv.quotation_id=q.quotation_id AND qv.version_number=q.version
                   JOIN leads l ON l.`$pk` = q.inquiry_id WHERE q.inquiry_id = ? ORDER BY q.quotation_id");
$q->execute([$iid]);
echo "\nQuotations / lead:\n";
foreach ($q->fetchAll() as $x) echo "  " . json_encode($x) . "\n";