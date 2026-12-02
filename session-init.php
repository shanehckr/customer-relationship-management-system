<?php
declare(strict_types=1);

require_once __DIR__ . '/config/environment.php';

const SESSION_TIMEOUT_SECONDS = 30 * 60;   // 30 minutes of inactivity

if (session_status() !== PHP_SESSION_ACTIVE) {
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.use_trans_sid', '0');
    // Make sure PHP's garbage collector never deletes an idle session before our own timeout does.
    ini_set('session.gc_maxlifetime', (string) (SESSION_TIMEOUT_SECONDS + 600));

    $sessionIsHttps = !empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off';

    session_set_cookie_params([
        'lifetime' => 0,                 // browser-session cookie; the server enforces the 30-minute limit
        'path'     => '/',
        'httponly' => true,
        'secure'   => $sessionIsHttps,   // false on local XAMPP (HTTP), true automatically under HTTPS
        'samesite' => 'Lax',
    ]);

    session_start();
}

// Never let the browser cache logged-in pages or API answers. Without this, the Back / Forward
// buttons can show an old copy of the dashboard after logout. A page can opt out by defining
// SESSION_NO_CACHE_HEADERS before including this file.
if (!defined('SESSION_NO_CACHE_HEADERS') && !headers_sent()) {
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    header('Expires: 0');
}

if (isset($_SESSION['user_id'])) {
    $sessionNow  = time();
    $sessionLast = (int) ($_SESSION['last_activity'] ?? 0);

    if ($sessionLast > 0 && ($sessionNow - $sessionLast) > SESSION_TIMEOUT_SECONDS) {
        // Timed out: drop everything and move to a brand-new, logged-out session (old one is deleted).
        $_SESSION = [];
        session_regenerate_id(true);
        $_SESSION['timed_out'] = true;

        if (defined('SESSION_API')) {
            http_response_code(401);
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: no-store');
            echo json_encode([
                'success' => false,
                'message' => 'You were logged out after 30 minutes of inactivity. Please log in again.',
                'code'    => 'session_expired',
            ], JSON_UNESCAPED_UNICODE);
            exit;
        }

        if (!defined('SESSION_NO_REDIRECT')) {
            header('Location: login.php?timeout=1');
            exit;
        }
        // SESSION_NO_REDIRECT (login/logout): carry on as a logged-out visitor.
    } elseif (!defined('SESSION_NO_TOUCH')) {
        // Still active: restart the 30-minute clock.
        $_SESSION['last_activity'] = $sessionNow;
    }
}

// Kick out sessions whose account was deleted (for example from another device).
if (isset($_SESSION['user_id']) && !defined('SESSION_NO_REDIRECT')) {
    try {
        require_once __DIR__ . '/config/database.php';   // gives $conn (mysqli)
        $chk = $conn->prepare('SELECT deleted_at FROM users WHERE user_id = ? LIMIT 1');
        $chkId = (int) $_SESSION['user_id'];
        $chk->bind_param('i', $chkId);
        $chk->execute();
        $acct = $chk->get_result()->fetch_assoc();
        $chk->close();

        if (!$acct || $acct['deleted_at'] !== null) {
            $_SESSION = [];
            session_regenerate_id(true);
            if (defined('SESSION_API')) {
                http_response_code(401);
                header('Content-Type: application/json; charset=utf-8');
                echo json_encode(['success' => false, 'message' => 'Please log in again.', 'code' => 'session_expired'], JSON_UNESCAPED_UNICODE);
                exit;
            }
            header('Location: login.php');
            exit;
        }
    } catch (Throwable $e) {
        error_log('session-init deleted-account check skipped: ' . $e->getMessage());   // never lock everyone out because of a DB hiccup
    }
}