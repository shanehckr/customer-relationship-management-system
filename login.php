<?php
declare(strict_types=1);

/** Authenticates users, verifies credentials, and initializes their sessions.*/

// Let MySQLi report database failures as exceptions.
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);

// Configure the session before starting it or sending HTML.
ini_set("session.use_strict_mode", "1");
ini_set("session.use_only_cookies", "1");

session_set_cookie_params([
    "httponly" => true,
    "secure" => false,     // Local XAMPP uses HTTP; enable secure cookies under HTTPS.
    "samesite" => "Lax"
]);

session_start();

// Do not cache the login page: Back / Forward must not show a stale form (or a stale redirect).
header("Cache-Control: no-store, no-cache, must-revalidate, max-age=0");
header("Pragma: no-cache");
header("Expires: 0");

// Reuse the shared MySQLi connection.
require_once __DIR__ . "/config/database.php";

// ---- Login protection settings (change the numbers here) ----
const LOGIN_MAX_ATTEMPTS = 5;     // wrong passwords allowed before the account is locked
const LOGIN_LOCK_MINUTES = 15;    // how long the account stays locked
const LOGIN_WARN_AT_LEFT = 5;     // show "N attempts left" once this many (or fewer) are left; 5 = show it from the 1st wrong password
const LOGIN_SUGGEST_RESET_AT_LEFT = 5;   // suggest Forgot Password (and highlight the link) when this many (or fewer) are left; 5 = on every wrong password

$errorMessage = "";
$suggestReset = false;            // true -> highlight the "Forgot Password?" link
$lockedUntilTs = 0;               // unix time when the lock ends (0 = not locked), used to keep the lock message correct on refresh
const LOGIN_FLASH_KEEP_SECONDS = 1800;   // a refreshed page keeps the last login result for this long (30 minutes)

// "Too many failed attempts. Try again in N minute(s)..."
$lockMessage = static function (int $seconds): string {
    $minutes = max(1, (int)ceil($seconds / 60));
    return "Too many failed attempts. Try again in " . $minutes . " minute" . ($minutes === 1 ? "" : "s") . ", or use Forgot Password to reset it.";
};
$identifier = "";
$identifierError = "";
$passwordError = "";
$credentialError = "";

// Shown after a successful sign-up (signup-api.php redirects here with ?registered=1).
$successMessage = (($_GET["registered"] ?? "") === "1")
    ? "Account created. Log in with your new username and password."
    : ((($_GET["reset"] ?? "") === "1")
        ? "Password updated. Log in with your new password."
        : "");

// Redirect authenticated users to the protected app.
if (isset($_SESSION["user_id"])) {
    header("Location: index.php");
    exit;
}

// Create a CSRF token for the login form.
if (empty($_SESSION["login_csrf_token"])) {
    $_SESSION["login_csrf_token"] = bin2hex(random_bytes(32));
}

// Show the result of the previous failed login again after a refresh (F5) or a revisit.
// It is kept in the session, so refreshing never re-sends the password and never counts as an attempt.
// It is replaced by the next login try, removed after a successful login, and dropped after 30 minutes.
if ($_SERVER["REQUEST_METHOD"] !== "POST" && isset($_SESSION["login_flash"]) && is_array($_SESSION["login_flash"])) {
    $flash = $_SESSION["login_flash"];
    $flashAge = time() - (int)($flash["savedAt"] ?? 0);
    $flashLockEnds = (int)($flash["lockedUntilTs"] ?? 0);
    $lockLeft = $flashLockEnds - time();
    if ($successMessage !== "" || $flashAge > LOGIN_FLASH_KEEP_SECONDS || ($flashLockEnds > 0 && $lockLeft <= 0)) {
        unset($_SESSION["login_flash"]);          // coming from sign-up / reset, too old, or the lock already ended
    } else {
        $str = static fn($key) => is_string($flash[$key] ?? null) ? $flash[$key] : "";
        $errorMessage = $str("errorMessage");
        $identifier = $str("identifier");
        $identifierError = $str("identifierError");
        $passwordError = $str("passwordError");
        $credentialError = $str("credentialError");
        $suggestReset = !empty($flash["suggestReset"]);
        if ($flashLockEnds > 0) {
            $lockedUntilTs = $flashLockEnds;
            $credentialError = $lockMessage($lockLeft);   // the minutes keep counting down
        }
    }
}

// Handle submitted login forms.
if ($_SERVER["REQUEST_METHOD"] === "POST") {
    $postedIdentifier = $_POST["identifier"] ?? "";
    $identifier = is_string($postedIdentifier) ? trim($postedIdentifier) : "";
    $submittedToken = $_POST["csrf_token"] ?? "";
    $sessionToken = $_SESSION["login_csrf_token"] ?? "";

    // Reject requests with a missing or invalid CSRF token.
    if (
        !is_string($submittedToken) ||
        !is_string($sessionToken) ||
        $sessionToken === "" ||
        !hash_equals($sessionToken, $submittedToken)
    ) {
        $errorMessage = "Your session expired. Refresh the page and try again.";
        unset($_SESSION["login_csrf_token"]);
        $_SESSION["login_csrf_token"] = bin2hex(random_bytes(32));
    } else {
        $password = $_POST["password"] ?? "";

        if (!is_string($password) || $password === "" || $identifier === "") {
            if ($identifier === "") $identifierError = "Enter your username or email.";
            if (!is_string($password) || $password === "") $passwordError = "Enter your password.";
        } else {
            try {
                // Use a prepared statement for the login lookup.
                // Match the submitted username or email.
                $statement = $conn->prepare(
                    "SELECT
                        u.user_id,
                        u.full_name,
                        u.username,
                        u.email,
                        u.password_hash,
                        u.role_id,
                        u.account_status AS status,
                        u.failed_login_attempts,
                        u.locked_until,
                        GREATEST(0, TIMESTAMPDIFF(SECOND, NOW(), u.locked_until)) AS lock_seconds,
                        r.role_name
                     FROM users AS u
                     INNER JOIN roles AS r ON r.role_id = u.role_id
                     WHERE (u.username = ? OR u.email = ?) AND u.deleted_at IS NULL
                     LIMIT 1"
                );

                $statement->bind_param(
                    "ss",
                    $identifier,
                    $identifier
                );

                $statement->execute();
                $user = $statement->get_result()->fetch_assoc();
                $statement->close();

                $lockSeconds = $user ? (int)($user["lock_seconds"] ?? 0) : 0;
                $isLocked = $user && $lockSeconds > 0;
                $validPassword = $user && password_verify($password, $user["password_hash"]);
                $loginOk = $user && !$isLocked && $validPassword && $user["status"] === "Active";
                $attemptedEmail = mb_substr($identifier, 0, 255);
                $ipAddress = mb_substr((string)($_SERVER["REMOTE_ADDR"] ?? ""), 0, 45);
                $attempt = $conn->prepare("INSERT INTO login_attempts (user_id, email_attempted, ip_address, success) VALUES (?, ?, ?, ?)");
                $attemptUserId = $user ? (int)$user["user_id"] : null;
                $attemptSuccess = $loginOk ? 1 : 0;
                $attempt->bind_param("issi", $attemptUserId, $attemptedEmail, $ipAddress, $attemptSuccess);
                $attempt->execute();
                $attempt->close();

                if (!$loginOk) {
                    $credentialError = "Invalid username/email or password.";

                    if ($user && $isLocked) {
                        // Already locked: correct or wrong password, tell the user how long to wait.
                        $credentialError = $lockMessage($lockSeconds);
                        $lockedUntilTs = time() + $lockSeconds;
                        $suggestReset = true;
                    } elseif ($user) {
                        // Count this failure. A lock that has already expired starts the count from zero.
                        $before = (int)$user["failed_login_attempts"];
                        if (!empty($user["locked_until"]) && $lockSeconds === 0) $before = 0;   // lock already ended
                        $newCount = $before + 1;
                        $lockNow = $newCount >= LOGIN_MAX_ATTEMPTS ? 1 : 0;

                        $failure = $conn->prepare("UPDATE users SET
                            failed_login_attempts = ?,
                            locked_until = IF(?, DATE_ADD(NOW(), INTERVAL " . (int)LOGIN_LOCK_MINUTES . " MINUTE), NULL),
                            last_failed_login_at = NOW()
                            WHERE user_id = ?");
                        $userIdForUpdate = (int)$user["user_id"];
                        $failure->bind_param("iii", $newCount, $lockNow, $userIdForUpdate);
                        $failure->execute();
                        $failure->close();

                        if ($lockNow) {
                            $credentialError = $lockMessage((int)LOGIN_LOCK_MINUTES * 60);
                            $lockedUntilTs = time() + (int)LOGIN_LOCK_MINUTES * 60;
                            $suggestReset = true;
                        } else {
                            $left = LOGIN_MAX_ATTEMPTS - $newCount;
                            if ($left <= LOGIN_WARN_AT_LEFT) {
                                $credentialError .= " " . $left . " attempt" . ($left === 1 ? "" : "s") . " left.";
                            }
                            if ($left <= LOGIN_SUGGEST_RESET_AT_LEFT) {
                                $credentialError .= " Forgot your password? Use Forgot Password below.";
                                $suggestReset = true;
                            }
                        }
                    }
                    $successMessage = "";
                } else {
                    $success = $conn->prepare("UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW() WHERE user_id = ?");
                    $success->bind_param("i", $user["user_id"]);
                    $success->execute();
                    $success->close();
                    // Regenerate the session ID after authentication.
                    session_regenerate_id(true);

                    // Store identity and authorization data, never the submitted password.
                    $_SESSION["user_id"] = (int) $user["user_id"];
                    $_SESSION["full_name"] = $user["full_name"];
                    $_SESSION["username"] = $user["username"];
                    $_SESSION["role_id"] = (int) $user["role_id"];
                    $_SESSION["role_name"] = $user["role_name"];

                    // Remove the form token and the old failed-login message after successful authentication.
                    unset($_SESSION["login_csrf_token"], $_SESSION["login_flash"]);

                    // Redirect to the protected app entry point.
                    header("Location: index.php");
                    exit;
                }
            } catch (mysqli_sql_exception $e) {
                // Log technical details privately; do not expose database errors to users.
                error_log("Login database error: " . $e->getMessage());
                http_response_code(500);
                $errorMessage = "Login is temporarily unavailable. Please try again later.";
                // On localhost only: show the real database error so it can be fixed. Never shown on a live site.
                $serverName = strtolower((string)($_SERVER["SERVER_NAME"] ?? ""));
                if (in_array($serverName, ["localhost", "127.0.0.1", "::1"], true)) {
                    $errorMessage .= " [DEBUG: " . $e->getMessage() . "]";
                }
            }
        }
    }

    // REDIRECT AFTER POST: a failed login must not stay a POST page, otherwise pressing
    // Refresh (F5) re-sends the same wrong password and counts as another attempt.
    // The result is kept in the session and shown once on a normal GET page instead.
    if (http_response_code() !== 500) {
        $_SESSION["login_flash"] = [
            "errorMessage" => $errorMessage,
            "identifier" => $identifier,
            "identifierError" => $identifierError,
            "passwordError" => $passwordError,
            "credentialError" => $credentialError,
            "suggestReset" => $suggestReset,
            "lockedUntilTs" => $lockedUntilTs,
            "savedAt" => time(),
        ];
        header("Location: login.php");
        exit;
    }
}
?>

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CRM - Log In</title>


<link rel="preload" as="image" href="background-picture/background-lightmode.png">
<link rel="preload" as="image" href="background-picture/background-darkmode.png">


  <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">

  <link rel="stylesheet" href="all-pages-css/stylesheet-login.css">
  <link rel="stylesheet" href="all-pages-css/cookie-consent.css">
  <link rel="stylesheet" href="all-pages-css/toast.css?v=2">
  <script src="all-pages-js/theme.js"></script>
  <script>
    if (sessionStorage.getItem('pageTransition') === 'true') {
      document.documentElement.classList.add('preload-transition');
    }
  </script>
</head>
<body class="d-flex align-items-center justify-content-center min-vh-100 p-3 p-md-4">


  <main class="login-container position-relative d-flex overflow-hidden rounded-4 shadow-lg w-100">


    <button type="button" class="theme-toggle position-absolute border-0 bg-transparent p-0" id="themeToggle" aria-label="Switch theme">
      <img src="icons/sun-icon.svg" class="sun-icon" alt="Sun Icon">
      <img src="icons/moon-icon.svg" class="moon-icon" alt="Moon Icon">
    </button>


    <section class="welcome-panel flex-grow-1 d-flex flex-column justify-content-start">
      <div class="welcome-content w-100">
        <p class="welcome-label fw-semibold text-uppercase">Welcome to</p>
        <h2 class="fw-bold">Espinosilla's Kainan</h2>
        <div class="accent rounded-pill"></div>
        <p class="description">Good food, memorable moments, and seamless experiences.</p>
      </div>
    </section>


    <section class="login-panel d-flex flex-column justify-content-center">
      <div class="form-content w-100">
        <h1 class="fw-bold mb-4">
          <span class="log-word">Log</span>
          <span class="in-word">in</span>
        </h1>

        <form id="loginForm" action="login.php" method="POST" class="d-flex flex-column" novalidate>
          <input type="hidden" name="csrf_token" value="<?= htmlspecialchars($_SESSION["login_csrf_token"] ?? "", ENT_QUOTES, "UTF-8") ?>">

          <?php if ($successMessage !== "") : ?>
            <div data-crm-toast="success" hidden>
              <?= htmlspecialchars($successMessage, ENT_QUOTES, "UTF-8") ?>
            </div>
          <?php endif; ?>

          <?php if ($errorMessage !== "") : ?>
            <div data-crm-toast="error" hidden>
              <?= htmlspecialchars($errorMessage, ENT_QUOTES, "UTF-8") ?>
            </div>
          <?php endif; ?>


          <div class="mb-3">
            <label for="email" class="form-label">Username</label>
            <div class="input-wrapper position-relative">
              <img src="icons/email-icon.svg" class="input-icon position-absolute" alt="Email Icon">
              <input type="text" id="email" name="identifier" class="form-control<?= ($identifierError !== "" || $credentialError !== "") ? " is-invalid" : "" ?>" autocomplete="username" required placeholder="Enter your username or email" value="<?= htmlspecialchars($identifier, ENT_QUOTES, "UTF-8") ?>" aria-describedby="loginIdentifierError" <?= ($identifierError !== "" || $credentialError !== "") ? 'aria-invalid="true"' : "" ?>>
            </div>
            <div class="su-field-error" id="loginIdentifierError" aria-live="polite"><?= htmlspecialchars($identifierError, ENT_QUOTES, "UTF-8") ?></div>
          </div>


          <div class="mb-2">
            <label for="password" class="form-label">Password</label>
            <div class="password-wrapper position-relative">
              <img src="icons/password-icon.svg" class="input-icon position-absolute" alt="Password Icon">
              <input type="password" id="password" name="password" class="form-control<?= ($passwordError !== "" || $credentialError !== "") ? " is-invalid" : "" ?>" autocomplete="current-password" required placeholder="Enter your password" aria-describedby="loginPasswordError" <?= ($passwordError !== "" || $credentialError !== "") ? 'aria-invalid="true"' : "" ?>>


              <button type="button" class="toggle-password position-absolute border-0 bg-transparent" id="togglePassword" aria-label="Toggle password visibility">
                <img src="icons/eye-closed.svg" class="eye-closed-icon" alt="Show Password">
                <img src="icons/eye-open.svg" class="eye-open-icon" alt="Hide Password">
              </button>
            </div>
            <div class="su-field-error" id="loginPasswordError" aria-live="polite"<?= $credentialError !== "" ? ' data-credential="1"' : "" ?>><?= htmlspecialchars($passwordError !== "" ? $passwordError : $credentialError, ENT_QUOTES, "UTF-8") ?></div>
          </div>


          <a href="forgot-password.php" class="forgot text-end d-block mb-3<?= $suggestReset ? ' is-suggested' : '' ?>">Forgot Password?</a>


          <button type="submit" class="btn btn-submit rounded-pill w-100 fw-semibold">Log in</button>

          <p class="auth-switch text-center mt-4 mb-0">
            Don't have an account? <a href="signup.php">Sign up</a>
          </p>
        </form>
      </div>
    </section>

  </main>


  <script src="all-pages-js/loading.js"></script>
  <script src="all-pages-js/function-for-login.js"></script>

<script src="all-pages-js/toast.js?v=2"></script>
<script src="all-pages-js/cookie-consent.js" defer></script>
</body>
</html>