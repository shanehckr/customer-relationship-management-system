<?php
/**
 * customer-inquiries-api.php - called by customer-pages.js (IW_API)
 *   GET  ?action=list    -> { success, csrf_token, inquiries: [...] }   (the customer's own inquiries)
 *   POST ?action=create  -> saves the inquiry as an UNASSIGNED lead, so it shows up in Sales > Available Inquiries.
 *   POST ?action=quotation_respond -> quotation_id, decision = accept | decline
 *   POST ?action=revision_submit   -> saves changed inquiry data against the existing inquiry and quotation version.
 *   POST ?action=cancel  -> inquiry_ref, reason (optional): the customer cancels her own inquiry BEFORE any quotation was sent
 *                           (closes it as Cancelled). Once a quotation was sent she can cancel the quotation instead.
 */
// Shared session setup: secure cookie settings + 30-minute inactivity timeout (replies 401 "session_expired" as JSON).
define('SESSION_API', true);
const MIN_CATERING_PAX = 8; // minimum guests for catering
require_once __DIR__ . '/session-init.php';

require __DIR__ . '/inquiry-common.php';
require __DIR__ . '/quotations-schema.php';
require_once __DIR__ . '/notifications-helper.php';   // bell notifications (see notifications-api.php)
require_once __DIR__ . '/booking-deadlines.php';        // CUSTOMER_MIN_DAYS_BEFORE_EVENT
require_once __DIR__ . '/includes/Mail/EmailNotificationService.php';

$customerId = $_SESSION['user_id'] ?? 0;
if (!is_int($customerId) || $customerId < 1) fail('Please log in again.', 401);

// Bind every inquiry operation to the active database account, not session aliases
// or identifiers supplied by the request.
$identity = $db->prepare('SELECT u.account_status, u.role_id, r.role_name
                          FROM users u JOIN roles r ON r.role_id = u.role_id
                          WHERE u.user_id = ? LIMIT 1');
$identity->execute([$customerId]);
$account = $identity->fetch();
if (!$account || $account['account_status'] !== 'Active') fail('Please log in again.', 401);
if ((int)$account['role_id'] !== (int)($_SESSION['role_id'] ?? 0)
    || strtolower(trim((string)$account['role_name'])) !== strtolower(trim((string)($_SESSION['role_name'] ?? '')))) {
    fail('Your account permissions changed. Please log in again.', 401);
}
if (strtolower(trim((string)$account['role_name'])) !== 'customer') {
    fail('You are not authorized to access customer inquiries.', 403);
}

$action = $_GET['action'] ?? '';
$configuredPickupLocation = trim((string)($config['pickup_location'] ?? ''));
if ($configuredPickupLocation === '') $configuredPickupLocation = trim((string)(getenv('CRM_PICKUP_LOCATION') ?: ''));

if ($action === 'pickup_location') {
    out(['success' => true, 'pickup_location' => $configuredPickupLocation]);
}

if ($action === 'booking_rules') {
    out(['success' => true, 'booking_rules' => customerInquiryDateRules()]);
}

if ($action === 'list') {
    if (empty($_SESSION['csrf_token'])) $_SESSION['csrf_token'] = bin2hex(random_bytes(16));
    $st = $db->prepare("SELECT l.*, c.id AS conversation_id FROM leads l
        LEFT JOIN `$DB_CRM`.cib_conversations c ON c.inquiry_id = l.`$LEAD_PK`
        WHERE l.customer_id = ? ORDER BY l.created_at DESC, l.`$LEAD_PK` DESC");
    $st->execute([$customerId]);
    $rawLeads = $st->fetchAll();
    // Structured inquiry_items are the authoritative menu, tier and quantity snapshot.
    // Keep them separate from the legacy display-label enrichment below.
    $savedItemsByLead = [];
    $leadIds = array_values(array_unique(array_filter(array_map(static fn($lead) => (int)($lead[$LEAD_PK] ?? 0), $rawLeads))));
    if ($leadIds) {
        try {
            $in = implode(',', array_fill(0, count($leadIds), '?'));
            $itemsQuery = $db->prepare("SELECT lead_id, menu_item_id, tier_id, item_name_snapshot, tier_name_snapshot, quantity, estimated_unit_price
                FROM inquiry_items WHERE lead_id IN ($in) ORDER BY inquiry_item_id ASC");
            $itemsQuery->execute($leadIds);
            foreach ($itemsQuery->fetchAll() as $item) {
                $savedItemsByLead[(int)$item['lead_id']][] = [
                    'menu_item_id' => (int)$item['menu_item_id'],
                    'tier_id' => $item['tier_id'] === null ? null : (int)$item['tier_id'],
                    'name' => (string)$item['item_name_snapshot'],
                    'tier' => (string)($item['tier_name_snapshot'] ?? ''),
                    'quantity' => (int)$item['quantity'],
                    'unit_price' => (float)$item['estimated_unit_price'],
                ];
            }
        } catch (Throwable $e) {
            error_log('customer-inquiries-api: saved menu item lookup failed: ' . $e->getMessage());
        }
    }
    // Menu items with each dish's tier PAX ("25 PAX") from Menu Management, same lookup the staff pages use.
    $menuByLead = [];
    try {
        foreach (enrichLeads($db, $DB_CRM, $rawLeads) as $e) $menuByLead[(int)$e['lead_id']] = $e['menu_items'] ?? [];
    } catch (Throwable $e) { error_log('customer-inquiries-api: menu lookup failed: ' . $e->getMessage()); }
    $rows = array_map(function ($l) use ($menuByLead, $savedItemsByLead) {
        $s = shapeLead($l);
        $s['decline_reason'] = (string)($l['decline_reason'] ?? '');
        $s['menu_item_ids'] = !empty($l['menu_item_ids']) ? (json_decode((string)$l['menu_item_ids'], true) ?: []) : [];
        $s['menu_items'] = $menuByLead[(int)$s['lead_id']] ?? [];
        $s['saved_menu_items'] = $savedItemsByLead[(int)$s['lead_id']] ?? [];
        return $s;
    }, $rawLeads);
    $quotes = quotesByInquiry($db, array_column($rows, 'lead_id'), true);   // customers never see Draft versions
    foreach ($rows as &$r) {
        $q = $quotes[(int)$r['lead_id']] ?? null;
        $r = quoteAttach($r, $q);
        if ($q && !empty($q['quotation_id'])) {
            $revisionState = $db->prepare('SELECT revision_reason FROM quotation_versions WHERE quotation_id = ? AND version_number = ? LIMIT 1');
            $revisionState->execute([(int)$q['quotation_id'], max(1, (int)$q['version'])]);
            $revisionRaw = $revisionState->fetchColumn();
            $revisionData = is_string($revisionRaw) ? json_decode($revisionRaw, true) : null;
            $r['quotation']['revision_pending'] = is_array($revisionData) && ($revisionData['status'] ?? '') === 'Pending review';
        }
        // A booking is written only by the verified deposit webhook. Use its existence as
        // the confirmation source so list, detail header, and progress cannot disagree.
        $booking = $db->prepare("SELECT b.booking_id, b.booking_ref, b.booking_status, b.quotation_total, b.deposit_required, b.amount_paid, b.remaining_balance, b.payment_status, (SELECT p.amount FROM payments p WHERE p.booking_id = b.booking_id AND p.payment_type = 'DEPOSIT' AND p.payment_status = 'PAID' LIMIT 1) AS verified_deposit FROM bookings b WHERE b.inquiry_id = ? AND b.customer_id = ? LIMIT 1");
        $booking->execute([(int)$r['lead_id'], $customerId]);
        $b = $booking->fetch(PDO::FETCH_ASSOC);
        $r['booking'] = $b ? [
            'booking_id' => (int)$b['booking_id'], 'booking_ref' => (string)$b['booking_ref'],
            'status' => 'Converted to Booking', 'total' => (float)$b['quotation_total'],
            'deposit_paid' => (float)($b['verified_deposit'] ?? 0), 'deposit_required' => (float)$b['deposit_required'],
            'remaining_balance' => (float)$b['remaining_balance'], 'payment_status' => (string)$b['payment_status']
        ] : null;
        // Progress follows the booking only after the verified-deposit booking row exists.
        $r['progress_step'] = $b ? 6 : inquiryProgressStep((string)$r['stage'], $q);
        $stage = (string)$r['stage'];
        if ($stage === 'Completed' && !$b) $r['progress_step'] = ($q && $q['status'] === 'Accepted') ? 4 : 2;
        $r['workflow_label'] = inquiryWorkflowLabel($stage, $q, (bool)$b);
        $r['inquiry_status'] = inquiryGeneralStatus($stage, (bool)$b);
        $r['status'] = $r['inquiry_status'];
    }
    unset($r);
    out(['success' => true, 'csrf_token' => $_SESSION['csrf_token'], 'inquiries' => $rows]);
}

if ($action === 'create' || $action === 'revision_submit') {
    $isRevision = $action === 'revision_submit';
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('POST required.', 405);
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['csrf_token'] ?? '');
    if (empty($_SESSION['csrf_token']) || !hash_equals($_SESSION['csrf_token'], (string)$token)) fail('Session expired. Refresh and try again.', 403);

    $pick = function (array $keys) { foreach ($keys as $k) if (isset($_POST[$k]) && trim((string)$_POST[$k]) !== '') return trim((string)$_POST[$k]); return ''; };
    $eventName   = $pick(['event_name']);
    $eventDate   = $pick(['event_date']);
    $location    = $pick(['event_location', 'venue']);
    $arrangement = $pick(['arrangement']);
    if ($arrangement === '') fail('Choose a catering arrangement.');
    $isPickup = arrangementIsPickup($arrangement);
    $isDelivery = arrangementIsDelivery($arrangement);
    $isOnsite = arrangementHasPax($arrangement);
    if (!$isPickup && !$isDelivery && !$isOnsite) fail('Choose a valid catering arrangement.');
    $inquiryTitle = arrangementInquiryTitle($arrangement, $eventName);
    $eventTimeIn = $isPickup ? $pick(['pickup_time', 'event_time']) : ($isDelivery ? $pick(['delivery_time', 'event_time']) : $pick(['event_time']));
    $delivery = [
        'barangay' => $pick(['delivery_barangay']),
        'city' => $pick(['delivery_city']),
        'province' => $pick(['delivery_province']),
        'landmark' => $pick(['delivery_landmark']),
        'instructions' => $pick(['delivery_instructions']),
    ];
    $pickupNotes = $pick(['pickup_notes']);
    $onsite = [
        'barangay' => $pick(['onsite_barangay']),
        'city' => $pick(['onsite_city']),
        'province' => $pick(['onsite_province']),
        'landmark' => $pick(['onsite_landmark']),
        'setup_notes' => $pick(['setup_notes']),
    ];
    $package     = $pick(['package']);
    $notes       = $pick(['notes']);
    $guestsInput = $pick(['expected_guests', 'guests', 'pax']);
    $dishes      = array_values(array_filter(array_map('trim', (array)($_POST['dishes'] ?? []))));
    $menuIds     = array_values(array_filter(array_map('trim', (array)($_POST['menu_item_ids'] ?? []))));
    $revisionQuotationId = $isRevision ? (int)($_POST['revision_quotation_id'] ?? 0) : 0;
    if ($isRevision && $revisionQuotationId < 1) fail('Choose the quotation you want to revise.', 400);

    if ($isOnsite) {
        if ($eventName === '') fail('Enter the event name.');
        if (mb_strlen($eventName) > 160) fail('Event name must be 160 characters or fewer.');
    } else {
        // The leads.event_name column is NOT NULL in existing installations; blank is the compatible
        // representation for Pickup and Delivery, where the order is not tied to an event.
        $eventName = '';
    }
    $dateLabel = $isPickup ? 'pickup date' : ($isDelivery ? 'delivery date' : 'event date');
    $datePhrase = $isOnsite ? 'an event date' : 'a ' . $dateLabel;
    $d = DateTime::createFromFormat('Y-m-d', $eventDate);
    if (!$d || $d->format('Y-m-d') !== $eventDate) fail('Choose a valid ' . $dateLabel . '.');
    if ($eventDate < date('Y-m-d')) fail('The ' . $dateLabel . ' cannot be in the past.');
    // 9:00 PM submission cutoff: from 9 PM the 3-day date is closed (staff cannot finish the quotation before 11 PM), so the earliest is 4 days away
    $earliest = customerEarliestEventDate();
    if ($eventDate < $earliest) {
        $afterCutoff = (int)date('G') >= CUSTOMER_SUBMIT_CUTOFF_HOUR;
        fail($afterCutoff
            ? 'Inquiries sent at or after 9:00 PM need ' . $datePhrase . ' at least ' . (CUSTOMER_MIN_DAYS_BEFORE_EVENT + 1) . ' days from today (earliest: ' . date('M j, Y', strtotime($earliest)) . ').'
            : 'Please choose ' . $datePhrase . ' at least ' . CUSTOMER_MIN_DAYS_BEFORE_EVENT . ' days from today (earliest: ' . date('M j, Y', strtotime($earliest)) . ').');
    }
    if ($isPickup) {
        if ($configuredPickupLocation === '') fail('Customer pickup is not configured. Please contact us before submitting a pickup inquiry.');
        $location = $configuredPickupLocation;
        if (mb_strlen($pickupNotes) > 500) fail('Pickup notes must be 500 characters or fewer.');
        $arrangementDetails = $pickupNotes !== '' ? ['pickup_notes' => $pickupNotes] : null;
    }

    if ($isDelivery) {
        $location = $pick(['delivery_address']);
        if ($location === '' || mb_strlen($location) > 255) fail('Enter a delivery address (max 255 characters).');
        foreach (['barangay' => 'Barangay', 'city' => 'City / Municipality', 'province' => 'Province'] as $key => $label) {
            if ($delivery[$key] === '') fail('Enter the delivery ' . strtolower($label) . '.');
            if (mb_strlen($delivery[$key]) > 100) fail($label . ' must be 100 characters or fewer.');
        }
        if (mb_strlen($delivery['landmark']) > 160) fail('Nearest landmark must be 160 characters or fewer.');
        if (mb_strlen($delivery['instructions']) > 500) fail('Delivery instructions must be 500 characters or fewer.');
        $arrangementDetails = $delivery;
    }

    if ($isOnsite) {
        if ($location === '' || mb_strlen($location) > 255) fail('Enter the event venue or address (max 255 characters).');
        foreach (['barangay' => 'Barangay', 'city' => 'City / Municipality', 'province' => 'Province'] as $key => $label) {
            if ($onsite[$key] === '') fail('Enter the venue ' . strtolower($label) . '.');
            if (mb_strlen($onsite[$key]) > 100) fail($label . ' must be 100 characters or fewer.');
        }
        if (mb_strlen($onsite['landmark']) > 160) fail('Nearest landmark must be 160 characters or fewer.');
        if (mb_strlen($onsite['setup_notes']) > 500) fail('Setup notes must be 500 characters or fewer.');
        $arrangementDetails = $onsite;
    }
    // Keep arrangement-specific extras in the existing JSON column; event location, time, and PAX stay in their canonical columns.
    $arrangementJson = $arrangementDetails === null ? null : json_encode($arrangementDetails, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($arrangementDetails !== null && $arrangementJson === false) fail('Could not read the arrangement details. Please check the text and try again.');

    // Pickup / Delivery / Event time: required, between 8:00 AM and 8:00 PM
    $eventTime = eventTimeClean($eventTimeIn);
    if ($eventTimeIn === '') fail('Choose the ' . strtolower(eventTimeLabel($arrangement)) . '.');
    if ($eventTime === '') fail('The ' . strtolower(eventTimeLabel($arrangement)) . ' must be between 8:00 AM and 8:00 PM.');
    if ($location === '') fail('Enter the venue or delivery address.');
    if (mb_strlen($location) > 255) fail('The location must be 255 characters or fewer.');
    // PAX only applies to Buffet with Setup; Pickup / Delivery never store a guest count
    if ($isOnsite) {
        if (!preg_match('/^\d+$/', $guestsInput) || (int)$guestsInput > 5000) {
            fail('Enter a whole number of guests, up to 5,000.');
        }
        if ((int)$guestsInput < MIN_CATERING_PAX) {
            fail('Our minimum for catering is ' . MIN_CATERING_PAX . ' pax.');
        }
        $guests = (int)$guestsInput;
    } else {
        $guests = null;
    }
    if (mb_strlen($notes) > 2000) fail('Notes are too long (max 2000 characters).');

    $name = sessionFirst(['customer_name', 'user_name', 'name', 'full_name']);
    $email = sessionFirst(['email', 'user_email']);
    try {
      if (!$isRevision) {
        // the customer's account lives in the users table; its email is saved on the inquiry so we can email them later
        $upk = usersPk($db, $DB_CRM);
        $c = $db->prepare("SELECT email FROM `$DB_CRM`.users WHERE `$upk` = ?");
        $c->execute([$customerId]);
        if ($row = $c->fetch()) { $email = trim((string)$row['email']) !== '' ? trim((string)$row['email']) : $email; }
      }
    } catch (Throwable $e) { error_log('create inquiry: could not read the users table: ' . $e->getMessage()); }
    if ($name === '') $name = 'Customer #' . $customerId;

    $db->beginTransaction();
    try {
        $revisionLead = null;
        $revisionQuote = null;
        $revisionItems = [];
        if ($isRevision) {
            $leadId = (int)($_POST['inquiry_id'] ?? 0);
            if ($leadId < 1) fail('Choose the inquiry you want to revise.', 400);
            $leadLock = $db->prepare("SELECT * FROM leads WHERE `$LEAD_PK` = ? AND customer_id = ? FOR UPDATE");
            $leadLock->execute([$leadId, $customerId]);
            $revisionLead = $leadLock->fetch(PDO::FETCH_ASSOC);
            if (!$revisionLead) fail('This inquiry does not belong to your account.', 403);
            if (in_array((string)$revisionLead['stage'], ['Declined', 'Cancelled', 'Completed', 'Confirmed'], true)) fail('This inquiry is closed and can no longer be changed.', 409);
            $quoteLock = $db->prepare('SELECT * FROM quotations WHERE quotation_id = ? AND inquiry_id = ? FOR UPDATE');
            $quoteLock->execute([$revisionQuotationId, $leadId]);
            $revisionQuote = $quoteLock->fetch(PDO::FETCH_ASSOC);
            if (!$revisionQuote) fail('Quotation not found for this inquiry.', 404);
            $latestLock = $db->prepare('SELECT quotation_id FROM quotations WHERE inquiry_id = ? ORDER BY version DESC, quotation_id DESC LIMIT 1 FOR UPDATE');
            $latestLock->execute([$leadId]);
            if ((int)$latestLock->fetchColumn() !== $revisionQuotationId) fail('This quotation is no longer current. Refresh your inquiries and try again.', 409);
            if (!in_array((string)$revisionQuote['status'], ['Sent', 'Accepted'], true)) fail('This quotation is no longer open for changes.', 409);
            $bookingCheck = $db->prepare('SELECT 1 FROM bookings WHERE inquiry_id = ? LIMIT 1');
            $bookingCheck->execute([$leadId]);
            if ($bookingCheck->fetchColumn()) fail('This inquiry is linked to a confirmed booking and can no longer be changed.', 409);
            $reasonCheck = $db->prepare('SELECT revision_reason FROM quotation_versions WHERE quotation_id = ? AND version_number = ? FOR UPDATE');
            $reasonCheck->execute([$revisionQuotationId, max(1, (int)$revisionQuote['version'])]);
            $revisionVersionRow = $reasonCheck->fetch(PDO::FETCH_ASSOC);
            if (!$revisionVersionRow) fail('The quotation version could not be found.', 409);
            $existingRevision = $revisionVersionRow['revision_reason'] ?? null;
            if (trim((string)$existingRevision) !== '') fail('A change request is already pending for this quotation.', 409);
            $ref = firstOf($revisionLead, ['inquiry_ref', 'inquiry_reference']);
        } else {
            do {
                $ref = 'EK-' . date('Y') . '-' . substr(strtoupper(bin2hex(random_bytes(3))), 0, 5);
                $checkRef = $db->prepare('SELECT 1 FROM leads WHERE inquiry_reference = ? OR inquiry_ref = ? LIMIT 1');
                $checkRef->execute([$ref, $ref]);
            } while ($checkRef->fetchColumn());
            $db->prepare("INSERT INTO leads (inquiry_reference, inquiry_ref, event_name, event_date, event_time, event_location, delivery_details, arrangement, stage, assigned_staff_id,
                    customer_id, customer_name, customer_email, package, dishes, menu_item_ids, notes, expected_guests, created_at)
                VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?,?,?,?,?)")
               ->execute([$ref, $ref, $eventName, $eventDate, $eventTime, $location, $arrangementJson, arrangementCanonical($arrangement), STAGE_NEW, $customerId, $name, $email, $package,
                          json_encode($dishes, JSON_UNESCAPED_UNICODE), json_encode($menuIds), $notes, $guests, now()]);
            $leadId = (int)$db->lastInsertId();
        }

        $itemInsert = $db->prepare('INSERT INTO inquiry_items (lead_id, menu_item_id, tier_id, item_name_snapshot, tier_name_snapshot, quantity, estimated_unit_price) VALUES (?,?,?,?,?,?,?)');
        if (count($menuIds) !== count($dishes)) fail('Refresh the menu and select your dishes again.');
        $menuLookup = $db->prepare("SELECT item_name, category, base_price FROM `$DB_CRM`.menu_items WHERE menu_item_id = ? AND status = 'Active' LIMIT 1");
        $tierLookup = $db->prepare("SELECT tier_id, tier_name, price FROM `$DB_CRM`.menu_item_tiers WHERE menu_item_id = ? AND tier_name = ? AND is_active = 1 LIMIT 1");
        foreach ($dishes as $index => $dish) {
            $menuId = (int)($menuIds[$index] ?? 0);
            if ($menuId < 1) fail('Refresh the menu and select your dishes again.');
            $menuLookup->execute([$menuId]);
            $official = $menuLookup->fetch(PDO::FETCH_ASSOC);
            if (!$official) fail('One of the selected menu items is no longer available. Refresh the menu and try again.');
            $regularCategories = ['Solo Orders', 'Chicken Wings', 'Chicken Inasal', 'Fried Chicken with Rice', 'Best Sellers', 'Silog Meals'];
            $bulkCategories = ['Bilao', 'Party Trays', 'Lechon'];
            $allowedCategories = $isOnsite ? $bulkCategories : array_merge($regularCategories, $bulkCategories);
            $isDineInOnly = preg_match('/\bunli\s*(rice|soup)\b/i', (string) $official['item_name'])
                || preg_match('/\bunli\b/i', (string) $official['category']);
            if ($isDineInOnly || !in_array($official['category'], $allowedCategories, true)) {
                fail('One of the selected menu items is not available for this service arrangement. Refresh the menu and try again.');
            }
            $itemName = (string) $official['item_name'];
            $tierName = null;
            $quantity = 1;
            $unitPrice = 0.0;
            $labelPattern = '/^' . preg_quote($itemName, '/') . '\s+-\s+(.*?)\s+\(([^()]*)\)(?:\s+x(\d+))?\s*$/u';
            if (preg_match($labelPattern, $dish, $parts)) {
                $tierName = trim($parts[1]) !== '' ? trim($parts[1]) : null;
                $quantity = isset($parts[3]) ? (int) $parts[3] : 1;
            }
            if ($quantity < 1 || $quantity > 20) fail('Menu item quantities must be between 1 and 20.');
            $tierId = null;
            if ($tierName !== null && $tierName !== '') {
                $tierLookup->execute([$menuId, $tierName]);
                $officialTier = $tierLookup->fetch(PDO::FETCH_ASSOC);
                if (!$officialTier) fail('One of the selected portion prices has changed. Refresh the menu and try again.');
                $tierId = (int)$officialTier['tier_id'];
                $tierName = (string)$officialTier['tier_name'];
                $unitPrice = (float)$officialTier['price'];
            } else {
                if ($official['base_price'] === null) fail('Choose a valid serving size or flavor for ' . $official['item_name'] . '.');
                $unitPrice = (float)$official['base_price'];
            }
            // "NAME - TIER (price) x2": keep the " x2", because My Inquiries and the sales quotation read the quantity from this line
            // (a dish without sizes needs the empty " - " so the quantity can still be read)
            $snapshot = (string)$official['item_name'] . ($tierName ? ' - ' . $tierName : ($quantity > 1 ? ' - ' : ''))
                . ' (' . '₱' . number_format($unitPrice, 2) . ')' . ($quantity > 1 ? ' x' . $quantity : '');
            $dishes[$index] = $snapshot;
            if ($isRevision) {
                $revisionItems[] = [
                    'menu_item_id' => $menuId,
                    'tier_id' => $tierId,
                    'item_name' => (string)$official['item_name'],
                    'category' => (string)$official['category'],
                    'tier_name' => $tierName,
                    'quantity' => $quantity,
                    'estimated_unit_price' => round($unitPrice, 2),
                ];
            } else {
                $itemInsert->execute([$leadId, $menuId, $tierId, mb_substr((string)$official['item_name'], 0, 150), $tierName, $quantity, $unitPrice]);
            }
        }
        if ($isRevision) {
            if (!$revisionItems) fail('Select at least one menu item.');
            $oldItemsSt = $db->prepare('SELECT menu_item_id, tier_id, quantity FROM inquiry_items WHERE lead_id = ? ORDER BY menu_item_id, tier_id');
            $oldItemsSt->execute([$leadId]);
            $oldItems = array_map(static function ($item) {
                return [(int)$item['menu_item_id'], (int)($item['tier_id'] ?? 0), (float)$item['quantity']];
            }, $oldItemsSt->fetchAll(PDO::FETCH_ASSOC));
            if (!$oldItems) {
                $oldDishes = json_decode((string)($revisionLead['dishes'] ?? ''), true) ?: [];
                $oldMenuIds = json_decode((string)($revisionLead['menu_item_ids'] ?? ''), true) ?: [];
                foreach ($oldDishes as $index => $oldDish) {
                    $oldDish = is_array($oldDish) ? (string)($oldDish['name'] ?? '') : (string)$oldDish;
                    $menuId = (int)($oldMenuIds[$index] ?? 0);
                    if ($menuId < 1 || $oldDish === '') continue;
                    $tierName = '';
                    $quantity = 1;
                    if (preg_match('/^.*?\s+-\s+(.*?)\s+\([^()]*\)(?:\s+x(\d+))?\s*$/u', $oldDish, $parts)) {
                        $tierName = trim($parts[1]);
                        $quantity = max(1, (int)($parts[2] ?? 1));
                    } elseif (preg_match('/^.*?\s+\([^()]*\)(?:\s+x(\d+))?\s*$/u', $oldDish, $parts)) {
                        $quantity = max(1, (int)($parts[1] ?? 1));
                    }
                    $tierId = 0;
                    if ($tierName !== '') {
                        $tierLookup->execute([$menuId, $tierName]);
                        $tierId = (int)($tierLookup->fetchColumn() ?: 0);
                    }
                    $oldItems[] = [$menuId, $tierId, (float)$quantity];
                }
            }
            $newItems = array_map(static function ($item) {
                return [(int)$item['menu_item_id'], (int)($item['tier_id'] ?? 0), (float)$item['quantity']];
            }, $revisionItems);
            $sortItems = static function (&$items) {
                usort($items, static function ($a, $b) { return [$a[0], $a[1], $a[2]] <=> [$b[0], $b[1], $b[2]]; });
            };
            $sortItems($oldItems);
            $sortItems($newItems);
            $oldDetails = $revisionLead['delivery_details'] ?? null;
            if (is_string($oldDetails)) $oldDetails = json_decode($oldDetails, true);
            if (!is_array($oldDetails)) $oldDetails = null;
            $oldSnapshot = [
                'arrangement' => (string)$revisionLead['arrangement'],
                'event_name' => (string)$revisionLead['event_name'],
                'event_date' => (string)$revisionLead['event_date'],
                'event_time' => substr((string)($revisionLead['event_time'] ?? ''), 0, 5),
                'event_location' => (string)$revisionLead['event_location'],
                'arrangement_details' => $oldDetails,
                'expected_guests' => $revisionLead['expected_guests'] !== null ? (int)$revisionLead['expected_guests'] : null,
                'package' => (string)($revisionLead['package'] ?? ''),
                'notes' => (string)($revisionLead['notes'] ?? ''),
                'items' => $oldItems,
            ];
            $requestedArrangement = arrangementCanonical($arrangement);
            $newSnapshot = [
                'arrangement' => $requestedArrangement,
                'event_name' => $eventName,
                'event_date' => $eventDate,
                'event_time' => $eventTime,
                'event_location' => $location,
                'arrangement_details' => $arrangementDetails,
                'expected_guests' => $guests,
                'package' => $package,
                'notes' => $notes,
                'items' => $newItems,
            ];
            if ($oldSnapshot == $newSnapshot) fail('No changes were made to this inquiry.', 409);

            $subtotal = array_reduce($revisionItems, static function ($sum, $item) { return $sum + $item['estimated_unit_price'] * $item['quantity']; }, 0.0);
            $serviceFee = serviceFeeFor($arrangement, $guests ?? 0)['fee'];
            $revisionData = [
                'status' => 'Pending review',
                'original_inquiry' => $oldSnapshot,
                'inquiry_id' => $leadId,
                'inquiry_reference' => $ref,
                'quotation_id' => $revisionQuotationId,
                'quotation_version' => (int)$revisionQuote['version'],
                'submitted_at' => now(),
                'service_arrangement' => $requestedArrangement,
                'event_name' => $eventName,
                'event_date' => $eventDate,
                'event_time' => $eventTime,
                'event_location' => $location,
                'arrangement_details' => $arrangementDetails,
                'expected_guests' => $guests,
                'package' => $package,
                'notes' => $notes,
                'items' => $revisionItems,
                'estimated_subtotal' => round($subtotal, 2),
                'estimated_service_fee' => round((float)$serviceFee, 2),
                'estimated_total' => round($subtotal + $serviceFee, 2),
            ];
            $revisionJson = json_encode($revisionData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if ($revisionJson === false) fail('Could not save the requested changes. Please try again.');
            $db->prepare('UPDATE quotation_versions SET revision_reason = ? WHERE quotation_id = ? AND version_number = ?')
               ->execute([$revisionJson, $revisionQuotationId, max(1, (int)$revisionQuote['version'])]);
            $db->prepare("UPDATE quotations SET status = 'Declined', responded_at = ? WHERE quotation_id = ?")
               ->execute([now(), $revisionQuotationId]);
            syncNormalizedQuotationVersion($db, $revisionQuotationId);
            $db->prepare("UPDATE leads SET stage = 'Negotiation' WHERE `$LEAD_PK` = ?")->execute([$leadId]);
            $savedRevision = $db->prepare('SELECT revision_reason FROM quotation_versions WHERE quotation_id = ? AND version_number = ?');
            $savedRevision->execute([$revisionQuotationId, max(1, (int)$revisionQuote['version'])]);
            $persistedRevision = json_decode((string)$savedRevision->fetchColumn(), true);
            $savedQuotation = $db->prepare('SELECT status FROM quotations WHERE quotation_id = ?');
            $savedQuotation->execute([$revisionQuotationId]);
            if (!is_array($persistedRevision) || ($persistedRevision['status'] ?? '') !== 'Pending review' || $savedQuotation->fetchColumn() !== 'Declined') {
                fail('We could not verify that your change request was saved. Please try again.');
            }

            $summary = [
                'Customer submitted a change request for ' . $ref . '.',
                'Service arrangement: ' . arrangementDisplay($requestedArrangement),
                ($isOnsite ? 'Event name: ' . $eventName . "\n" : '') . ucfirst(arrangementDateLabel($requestedArrangement)) . ': ' . date('M j, Y', strtotime($eventDate)),
                'Time: ' . eventTimeDisplay($eventTime),
                'Location: ' . $location,
                'Guests: ' . ($guests !== null ? (string)$guests : 'Not applicable'),
                'Additional information: ' . ($notes !== '' ? $notes : 'None'),
                'Requested menu changes:',
            ];
            foreach ($revisionItems as $item) {
                $summary[] = '- ' . $item['item_name'] . ($item['tier_name'] !== '' ? ' - ' . $item['tier_name'] : '')
                    . ' x' . $item['quantity'] . ' @ ' . quotePeso($item['estimated_unit_price']);
            }
            $summary[] = 'Revised estimate: ' . quotePeso($revisionData['estimated_total']) . ' (official quotation v' . (int)$revisionQuote['version'] . ' retained for review).';
            $cv = $db->prepare("SELECT id FROM `$DB_CRM`.cib_conversations WHERE inquiry_id = ? LIMIT 1");
            $cv->execute([$leadId]);
            if ($conv = $cv->fetch(PDO::FETCH_ASSOC)) {
                $db->prepare("INSERT INTO `$DB_CRM`.cib_messages (conversation_id, sender_type, sender_name, message, attachments, created_at) VALUES (?,?,?,?,NULL,?)")
                   ->execute([(int)$conv['id'], 'customer', 'You', implode("\n", $summary), now()]);
                $db->prepare("UPDATE `$DB_CRM`.cib_conversations SET updated_at = ? WHERE id = ?")->execute([now(), (int)$conv['id']]);
            }
            $db->commit();
            if (!empty($revisionLead['assigned_staff_id'])) {
                notifySend($db, [
                    'type' => 'deal', 'kind' => 'inquiry', 'ref' => $ref,
                    'title' => 'Inquiry changes requested',
                    'message' => ($name !== '' ? $name : 'The customer') . ' submitted requested changes for ' . $ref . '.',
                    'user_ids' => [(int)$revisionLead['assigned_staff_id']],
                    'exclude_user_id' => $customerId,
                ]);
            }
            out(['success' => true, 'revision_pending' => true, 'message' => 'Your change request was submitted to our team for review.', 'inquiry_id' => $leadId, 'inquiry_ref' => $ref]);
        }
        $db->prepare('UPDATE leads SET dishes = ? WHERE lead_id = ?')->execute([json_encode($dishes, JSON_UNESCAPED_UNICODE), $leadId]);

        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    // Bell: every Sales Staff sees the new inquiry in Available Inquiries; Admin and Manager are added by the helper.
    notifySend($db, [
        'type' => 'lead', 'kind' => 'available', 'ref' => $ref,
        'title' => 'New inquiry',
        'message' => $name . ' submitted ' . $ref . ': ' . $inquiryTitle,
        'roles' => ['Sales Staff'],
        'exclude_user_id' => $customerId,
    ]);
    // Bell: thank the customer right away (the chat only opens once a Sales Staff accepts the inquiry).
    notifySend($db, [
        'type' => 'lead', 'kind' => 'inquiry', 'ref' => $ref,
        'title' => 'Inquiry received',
        'message' => 'Thank you! We received your ' . $inquiryTitle . '. Please wait while our team reviews it.',
        'user_ids' => [$customerId], 'include_admins' => false,
    ]);
    $recipient = EmailNotificationService::customerRecipient($db, $customerId, $email, $name);
    EmailNotificationService::queue(
        $db,
        $customerId,
        $recipient['email'],
        $recipient['name'],
        'inquiry_received',
        'Inquiry received - ' . $ref,
        [
            'heading' => 'Inquiry Received',
            'greeting' => $recipient['name'],
            'message' => 'We received your inquiry. Submitting an inquiry does not confirm a booking or reserve your requested date.',
            'rows' => [
                'Inquiry reference' => $ref,
                'Inquiry title' => $inquiryTitle,
                ucfirst(arrangementDateLabel($arrangement)) => date('F j, Y', strtotime($eventDate)),
                'Service arrangement' => arrangementDisplay($arrangement),
                'Submission status' => 'Submitted',
            ],
            'button_text' => 'View My Inquiries',
            'button_url' => EmailNotificationService::customerAppUrl($db, 'customer-inquiries.html'),
        ],
        'inquiry_received:' . $leadId,
        'lead',
        $leadId
    );
    out(['success' => true, 'message' => 'Inquiry submitted. We will be in touch soon.', 'inquiry_ref' => $ref, 'inquiry_id' => $leadId]);
}

/** 1 Submitted, 2 Under review, 3 Quotation sent, 4 Quotation accepted, 5 Deposit verified, 6 Booking confirmed. */
function inquiryProgressStep(string $stage, ?array $quote): int {
    if ($quote && $quote['status'] === 'Accepted') return 4;
    if (in_array($stage, ['Cancelled', 'Declined'], true) && $quote && ($quote['status'] ?? '') === 'Declined') return 3;
    if ($stage === 'Quotation Sent' || $stage === 'Negotiation') return 3;
    if ($stage === 'New Inquiry') return 1;
    return 2;
}

if ($action === 'quotation_respond') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('POST required.', 405);
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['csrf_token'] ?? '');
    if (empty($_SESSION['csrf_token']) || !hash_equals($_SESSION['csrf_token'], (string)$token)) fail('Session expired. Refresh and try again.', 403);
    $decision = $_POST['decision'] ?? '';
    if ($decision === 'change') fail('Please submit changes from the inquiry revision form.', 409);
    if (!in_array($decision, ['accept', 'decline'], true)) fail('Choose accept or cancel.');
    $reason = trim((string)($_POST['reason'] ?? ''));
    if ($decision === 'change' && $reason === '') fail('Please tell us what you would like to change.');

    $db->beginTransaction();
    try {
        // the quotation must belong to one of THIS customer's inquiries
        $st = $db->prepare("SELECT q.*, l.`$LEAD_PK` AS lead_pk, l.stage AS lead_stage, l.event_name AS lead_event_name, l.event_date AS lead_event_date, l.arrangement AS lead_arrangement, l.assigned_staff_id AS lead_staff_id FROM quotations q JOIN leads l ON l.`$LEAD_PK` = q.inquiry_id
                            WHERE q.quotation_id = ? AND l.customer_id = ? FOR UPDATE");
        $st->execute([(int)($_POST['quotation_id'] ?? 0), $customerId]);
        $q = $st->fetch();
        if (!$q) { $db->rollBack(); fail('Quotation not found.', 404); }
        $q = quoteHydrate($db, $q);
        if (in_array((string)$q['lead_stage'], ['Declined', 'Cancelled', 'Completed'], true)) { $db->rollBack(); fail('This inquiry is closed and can no longer be changed.', 409); }
        if ($decision === 'change') {
            // a change request is allowed while the quotation is open (Sent) or accepted but not yet paid
            $paid = in_array($q['lead_stage'], ['Confirmed', 'Completed'], true);
            if ($paid) { $db->rollBack(); fail('The deposit was already paid, so this booking is confirmed. Please message the catering team to change it.', 409); }
            if (!in_array($q['status'], ['Sent', 'Accepted'], true)) { $db->rollBack(); fail('This quotation is no longer open for changes (' . strtolower($q['status']) . ').', 409); }
        } else {
            if ($q['status'] !== 'Sent') { $db->rollBack(); fail('This quotation is no longer open for a response (' . strtolower($q['status']) . ').', 409); }
            if ($q['valid_until'] && deadlineExpired($q['valid_until'], $q['valid_until_time'] ?? null)) { $db->rollBack(); fail('This quotation has expired (it was valid until ' . deadlineLabel($q['valid_until'], $q['valid_until_time'] ?? null) . '). Please ask the catering team for a new one.', 409); }
        }

        $iid = (int)$q['inquiry_id'];
        // 'change' closes this version (Declined) and moves the inquiry back to Negotiation so staff can send a revised quotation
        $newStatus = $decision === 'accept' ? 'Accepted' : 'Declined';
        $db->prepare('UPDATE quotations SET status = ?, responded_at = ? WHERE quotation_id = ?')->execute([$newStatus, now(), $q['quotation_id']]);
        syncNormalizedQuotationVersion($db, (int)$q['quotation_id']);
        if ($decision === 'change') $db->prepare("UPDATE leads SET stage = 'Negotiation' WHERE `$LEAD_PK` = ?")->execute([$iid]);
        elseif ($decision === 'decline') $db->prepare("UPDATE leads SET stage = 'Cancelled', declined_at = ? WHERE `$LEAD_PK` = ?")->execute([now(), $iid]);   // declining the quotation closes the inquiry

        // keep the customer's reason on the inquiry itself so Sales Staff / Manager see it in the detail page (column: leads.decline_reason)
        if ($decision === 'decline' && $reason !== '') {
            try { $db->prepare("UPDATE leads SET decline_reason = ? WHERE `$LEAD_PK` = ?")->execute([mb_substr($reason, 0, 500), $iid]); }
            catch (Throwable $e) { error_log('customer-inquiries-api: decline_reason not saved (run the ALTER TABLE): ' . $e->getMessage()); }
        }

        $inquiryTitle = arrangementInquiryTitle($q['lead_arrangement'] ?? '', $q['lead_event_name'] ?? '');
        $ref = '**' . $inquiryTitle . '**';
        if ($decision === 'accept') {
            $text = 'I accept the quotation for ' . $ref . '. I will pay the ' . quotePeso($q['deposit_amount']) . ' deposit to confirm my booking.';
        } elseif ($decision === 'change') {
            $text = 'I would like to request changes to the quotation for ' . $ref . ($q['status'] === 'Accepted' ? ' (I had accepted it, but changed my mind before paying)' : '') . '. Requested changes: ' . mb_substr($reason, 0, 1000) . ' Could you please send a revised quotation?';
        } else {
            $text = 'I am cancelling the quotation and will not proceed with ' . $ref . '.' . ($reason !== '' ? ' Reason: ' . mb_substr($reason, 0, 500) : '');
        }
        $cv = $db->prepare("SELECT id FROM `$DB_CRM`.cib_conversations WHERE inquiry_id = ? LIMIT 1");
        $cv->execute([$iid]);
        if ($conv = $cv->fetch()) {
            $db->prepare("INSERT INTO `$DB_CRM`.cib_messages (conversation_id, sender_type, sender_name, message, attachments, created_at) VALUES (?,?,?,?,NULL,?)")
               ->execute([$conv['id'], 'customer', 'You', $text, now()]);
            // After acceptance, the catering team reminds the customer about the cancellation policy.
            if ($decision === 'accept') {
            $dateLabel = arrangementDateLabel($q['lead_arrangement'] ?? '');
            $cancelMsg = 'Thank you for accepting the quotation for **' . $inquiryTitle . '**! '
                    . 'Please pay the ' . quotePeso($q['deposit_amount']) . ' deposit to confirm your booking and reserve the ' . $dateLabel . '. '
                    . 'Please note: once the deposit is paid, the booking is confirmed and **cancellations are non-refundable**. '
                    . 'If you need to make any changes, please message us before paying the deposit.';
                $at = date('Y-m-d H:i:s', strtotime(now()) + 1);
                $db->prepare("INSERT INTO `$DB_CRM`.cib_messages (conversation_id, sender_type, sender_name, message, attachments, created_at) VALUES (?,?,?,?,NULL,?)")
                   ->execute([$conv['id'], 'staff', 'Catering Team', $cancelMsg, $at]);
            }
            $db->prepare("UPDATE `$DB_CRM`.cib_conversations SET updated_at = ? WHERE id = ?")->execute([now(), $conv['id']]);
        }
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        throw $e;
    }
    // Bell: the Sales Staff who handles this inquiry (+ Admin / Manager) hears what the customer decided.
    $nfEvent = arrangementInquiryTitle($q['lead_arrangement'] ?? '', $q['lead_event_name'] ?? '');
    $nfWho = nfUserName($db, $customerId);
    $nfTitle = ['accept' => 'Quotation accepted', 'decline' => 'Quotation cancelled', 'change' => 'Changes requested'][$decision];
    $nfVerb = ['accept' => 'accepted', 'decline' => 'cancelled', 'change' => 'requested changes to'][$decision];
    notifySend($db, [
        'type' => 'deal', 'kind' => 'inquiry', 'ref' => 'INQ-' . str_pad((string)$iid, 4, '0', STR_PAD_LEFT),
        'title' => $nfTitle,
        'message' => $nfWho . ' ' . $nfVerb . ' the quotation for ' . $nfEvent . '.' . ($decision !== 'accept' && $reason !== '' ? ' Reason: ' . mb_substr($reason, 0, 120) : ''),
        'user_ids' => !empty($q['lead_staff_id']) ? [(int)$q['lead_staff_id']] : [],
        'exclude_user_id' => $customerId,
    ]);
    if ($decision === 'accept') {
        $recipient = EmailNotificationService::customerRecipient($db, $customerId);
        EmailNotificationService::queue(
            $db,
            $customerId,
            $recipient['email'],
            $recipient['name'],
            'deposit_payment_required',
            'Deposit payment required - ' . quoteRef($iid),
            [
                'heading' => 'Deposit Payment Required',
                'greeting' => $recipient['name'],
                'message' => 'You accepted the quotation, but your booking is not confirmed yet. Pay the required ' . (int)($q['deposit_rate'] ?? round(QUOTE_DEPOSIT_RATE * 100)) . '% deposit to reserve the requested date. We will confirm your booking after the payment is verified.',
                'amount' => 'PHP ' . number_format((float) $q['deposit_amount'], 2),
                'rows' => [
                    'Inquiry or quotation reference' => quoteRef($iid),
        'Inquiry title' => $nfEvent,
                    ucfirst(arrangementDateLabel($q['lead_arrangement'] ?? '')) => !empty($q['lead_event_date']) ? date('F j, Y', strtotime((string) $q['lead_event_date'])) : '',
                    'Total quotation amount' => 'PHP ' . number_format((float) $q['total'], 2),
                    'Required deposit' => 'PHP ' . number_format((float) $q['deposit_amount'], 2),
                    'Quotation validity' => !empty($q['valid_until']) ? deadlineLabel((string) $q['valid_until'], $q['valid_until_time'] ?? null) : '',
                ],
                'button_text' => 'Review My Inquiries',
                'button_url' => EmailNotificationService::customerAppUrl($db, 'customer-inquiries.html'),
            ],
            'deposit_payment_required:' . (int) $q['quotation_id'],
            'quotation',
            (int) $q['quotation_id']
        );
    }
    $quote = quotesByInquiry($db, [$iid], true)[$iid] ?? null;
    out(['success' => true, 'decision' => $decision, 'quotation' => $quote,
         'message' => $decision === 'accept'
             ? 'Quotation accepted. Your acceptance was sent to the catering team. Use the Pay deposit button to confirm your booking.'
             : ($decision === 'change'
                 ? 'Change request sent. The catering team will send you a revised quotation.'
             : 'Quotation cancelled. The catering team will be notified.')]);
}

/* The customer cancels her own inquiry. Only allowed while NO quotation has been sent by Sales Staff (and no booking exists).
   After a quotation was sent she can cancel the quotation instead, which closes the inquiry. */
if ($action === 'cancel') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('POST required.', 405);
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['csrf_token'] ?? '');
    if (empty($_SESSION['csrf_token']) || !hash_equals($_SESSION['csrf_token'], (string)$token)) fail('Session expired. Refresh and try again.', 403);
    $cancelRef = trim((string)($_POST['inquiry_ref'] ?? ''));
    $cancelId = (int)($_POST['inquiry_id'] ?? 0);
    if ($cancelId) {
        // an id sent by the page is only trusted if the inquiry is this customer's (checked again below with FOR UPDATE)
        $own = $db->prepare("SELECT 1 FROM leads WHERE `$LEAD_PK` = ? AND customer_id = ? LIMIT 1");
        $own->execute([$cancelId, $customerId]);
        if (!$own->fetchColumn()) $cancelId = 0;
    }
    if (!$cancelId && $cancelRef !== '') {
        // customer references look like EK-2026-E6479 (stored on the lead); only the INQ-0004 style is numeric
        $rf = $db->prepare("SELECT `$LEAD_PK` FROM leads WHERE (inquiry_ref = ? OR inquiry_reference = ?) AND customer_id = ? LIMIT 1");
        $rf->execute([$cancelRef, $cancelRef, $customerId]);
        $cancelId = (int)$rf->fetchColumn();
        if (!$cancelId && preg_match('/^INQ-\d+$/i', $cancelRef)) $cancelId = leadIdFromRef($cancelRef);
    }
    $reason = trim((string)($_POST['reason'] ?? ''));
    if (!$cancelId) fail('Inquiry not found.', 404);

    $db->beginTransaction();
    try {
        // the inquiry must belong to THIS customer
        $st = $db->prepare("SELECT `$LEAD_PK` AS lead_pk, stage, event_name, arrangement, assigned_staff_id FROM leads WHERE `$LEAD_PK` = ? AND customer_id = ? FOR UPDATE");
        $st->execute([$cancelId, $customerId]);
        $lead = $st->fetch();
        if (!$lead) { $db->rollBack(); fail('Inquiry not found.', 404); }
        $inquiryTitle = arrangementInquiryTitle($lead['arrangement'] ?? '', $lead['event_name'] ?? '');
        if (in_array((string)$lead['stage'], ['Cancelled', 'Declined', 'Completed'], true)) { $db->rollBack(); fail('This inquiry is already closed.', 409); }
        if (!in_array((string)$lead['stage'], [STAGE_NEW, STAGE_PROGRESS], true)) { $db->rollBack(); fail('A quotation was already sent for this inquiry. Please cancel the quotation instead.', 409); }

        // no quotation that Sales Staff already sent (drafts are not visible to the customer, so they do not count)
        $qs = $db->prepare("SELECT 1 AS found FROM quotations WHERE inquiry_id = ? AND LOWER(status) NOT LIKE '%draft%' LIMIT 1");
        $qs->execute([$cancelId]);
        if ($qs->fetch()) { $db->rollBack(); fail('A quotation was already sent for this inquiry. Please cancel the quotation instead.', 409); }

        // and it must not already be a booking
        $bk = $db->prepare("SELECT 1 AS found FROM bookings WHERE inquiry_id = ? LIMIT 1");
        $bk->execute([$cancelId]);
        if ($bk->fetch()) { $db->rollBack(); fail('This inquiry is already a confirmed booking.', 409); }

        $db->prepare("UPDATE leads SET stage = 'Cancelled', declined_at = ? WHERE `$LEAD_PK` = ?")->execute([now(), $cancelId]);
        if ($reason !== '') {
            try { $db->prepare("UPDATE leads SET decline_reason = ? WHERE `$LEAD_PK` = ?")->execute([mb_substr($reason, 0, 500), $cancelId]); }
            catch (Throwable $e) { error_log('customer-inquiries-api: decline_reason not saved: ' . $e->getMessage()); }
        }

        // if a chat was already opened (staff accepted it), tell the team there too
        $cv = $db->prepare("SELECT id FROM `$DB_CRM`.cib_conversations WHERE inquiry_id = ? LIMIT 1");
        $cv->execute([$cancelId]);
        if ($conv = $cv->fetch()) {
            $evLabel = '**' . $inquiryTitle . '**';
            $text = 'I am cancelling my inquiry for ' . $evLabel . '.' . ($reason !== '' ? ' Reason: ' . mb_substr($reason, 0, 500) : '');
            $db->prepare("INSERT INTO `$DB_CRM`.cib_messages (conversation_id, sender_type, sender_name, message, attachments, created_at) VALUES (?,?,?,?,NULL,?)")
               ->execute([$conv['id'], 'customer', 'You', $text, now()]);
            $db->prepare("UPDATE `$DB_CRM`.cib_conversations SET updated_at = ? WHERE id = ?")->execute([now(), $conv['id']]);
        }
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        throw $e;
    }
    // Bell: the Sales Staff who handles this inquiry (+ Admin / Manager) hears that the customer cancelled.
    $nfEvent = $inquiryTitle;
    notifySend($db, [
        'type' => 'lead', 'kind' => 'inquiry', 'ref' => 'INQ-' . str_pad((string)$cancelId, 4, '0', STR_PAD_LEFT),
        'title' => 'Inquiry cancelled',
        'message' => nfUserName($db, $customerId) . ' cancelled the inquiry for ' . $nfEvent . '.' . ($reason !== '' ? ' Reason: ' . mb_substr($reason, 0, 120) : ''),
        'user_ids' => !empty($lead['assigned_staff_id']) ? [(int)$lead['assigned_staff_id']] : [],
        'exclude_user_id' => $customerId,
    ]);
    out(['success' => true, 'message' => 'Your inquiry was cancelled.']);
}

fail('Unknown action.', 400);