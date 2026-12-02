<?php
declare(strict_types=1);

/*
 * Tiny "am I still logged in?" check, used by the dashboard when the browser Back / Forward
 * buttons bring an old copy of the page back.
 * Answers 200 when the user is logged in, 401 when there is no session (e.g. after logout).
 * Put this file next to index.php.
 */

define("SESSION_API", true);        // an expired session answers with JSON 401 instead of a redirect
define("SESSION_NO_TOUCH", true);   // a check must not restart the 30-minute inactivity clock
require_once __DIR__ . "/session-init.php";

header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store, private");

if (!isset($_SESSION["user_id"])) {
    http_response_code(401);
    echo json_encode(["success" => false, "code" => "no_session", "message" => "No active session."]);
    exit;
}

echo json_encode(["success" => true]);