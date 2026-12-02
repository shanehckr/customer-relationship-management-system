<?php
declare(strict_types=1);

function passwordPolicyError(string $password): ?string
{
    if (!mb_check_encoding($password, "UTF-8")) {
        return "Password must contain valid text.";
    }
    if (mb_strlen($password, "UTF-8") < 12) {
        return "Password must be at least 12 characters.";
    }
    if (strlen($password) > 72) {
        return "Password must be no more than 72 bytes.";
    }
    if (strpos($password, "\0") !== false) {
        return "Password cannot contain a null character.";
    }
    if (!preg_match('/[A-Z]/', $password)) {
        return "Password must include at least one uppercase letter (A-Z).";
    }
    if (!preg_match('/[a-z]/', $password)) {
        return "Password must include at least one lowercase letter (a-z).";
    }
    if (!preg_match('/[0-9]/', $password)) {
        return "Password must include at least one number (0-9).";
    }
    if (!preg_match('/[^A-Za-z0-9\s]/', $password)) {
        return "Password must include at least one special character.";
    }

    $normalized = strtolower(preg_replace(
        '/[^A-Za-z0-9]/',
        '',
        strtr($password, ["@" => "a", "$" => "s"])
    ) ?? "");
    $leetNormalized = strtr($normalized, ["0" => "o", "1" => "i", "3" => "e", "5" => "s", "7" => "t"]);
    $commonPasswords = [
        "password", "password1", "password12", "password123", "passw0rd",
        "passw0rd1", "passw0rd123", "qwerty", "qwerty123", "123456",
        "123456789", "1234567890", "111111", "000000", "abc123",
        "letmein", "welcome", "welcome1", "admin", "admin123", "iloveyou",
        "sunshine", "monkey", "dragon", "football", "master", "changeme",
        "trustno1", "secret", "login", "princess", "baseball", "asdfghjkl",
        "zxcvbnm", "access", "freedom", "hello", "whatever", "starwars",
    ];
    if (in_array($normalized, $commonPasswords, true) || in_array($leetNormalized, $commonPasswords, true)) {
        return "Choose a password that is not commonly used.";
    }

    return null;
}

const PASSWORD_STRENGTH_COMMON = [
    "password", "password1", "password12", "password123", "passw0rd",
    "passw0rd1", "passw0rd123", "qwerty", "qwerty123", "123456",
    "123456789", "1234567890", "111111", "000000", "abc123",
    "letmein", "welcome", "welcome1", "admin", "admin123", "iloveyou",
    "sunshine", "monkey", "dragon", "football", "master", "changeme",
    "trustno1", "secret", "login", "princess", "baseball", "asdfghjkl",
    "zxcvbnm", "access", "freedom", "hello", "whatever", "starwars",
];

/**
 * Server-side twin of the strength meter on the sign-up and reset-password pages.
 * Only a "Strong" password may be saved. Run passwordPolicyError() first; this adds the Strong check.
 * Keep the numbers in step with rateStrength() in signup.js and reset-password.php.
 *
 * @return array{strength: string, tip: string}  strength is "Weak", "Fair" or "Strong".
 */
function passwordStrengthRating(string $password): array
{
    $chars = preg_split("//u", $password, -1, PREG_SPLIT_NO_EMPTY);
    if ($chars === false) {
        $chars = str_split($password); // not valid UTF-8: fall back to bytes
    }
    $length = count($chars);

    $pool = 0;
    if (preg_match("/[a-z]/", $password) === 1) $pool += 26;
    if (preg_match("/[A-Z]/", $password) === 1) $pool += 26;
    if (preg_match("/[0-9]/", $password) === 1) $pool += 10;
    if (preg_match("/[^A-Za-z0-9\\s]/", $password) === 1) $pool += 32;
    $score = $length * log(max($pool, 1), 2);

    $normalized = strtolower($password);
    $normalized = str_replace(["@", "$"], ["a", "s"], $normalized);
    $normalized = (string) preg_replace("/[^a-z0-9]/", "", $normalized);
    $leetNormalized = strtr($normalized, ["0" => "o", "1" => "i", "3" => "e", "5" => "s", "7" => "t"]);

    $tip = "";
    foreach (["password", "welcome", "qwerty", "admin", "letmein", "sunshine", "iloveyou"] as $fragment) {
        if (strpos($normalized, $fragment) !== false) {
            $score -= 30;
            $tip = "Avoid common words like \"welcome\" or \"password\".";
            break;
        }
    }

    // Longest run of characters that go up or down by one (1234, abcd)
    $run = 1;
    $longestRun = 1;
    for ($i = 1; $i < $length; $i++) {
        $current = strlen($chars[$i]) === 1 ? ord($chars[$i]) : (int) mb_ord($chars[$i], "UTF-8");
        $previous = strlen($chars[$i - 1]) === 1 ? ord($chars[$i - 1]) : (int) mb_ord($chars[$i - 1], "UTF-8");
        $run = abs($current - $previous) === 1 ? $run + 1 : 1;
        $longestRun = max($longestRun, $run);
    }
    if ($longestRun >= 4) {
        $score -= ($longestRun - 2) * 5;
        if ($tip === "") $tip = "Avoid sequences like 1234 or abcd.";
    }

    $unique = count(array_unique($chars));
    if ($unique < $length * 0.6) {
        $score -= ($length - $unique) * 2;
        if ($tip === "") $tip = "Avoid repeating the same characters.";
    }

    if (in_array($normalized, PASSWORD_STRENGTH_COMMON, true) || in_array($leetNormalized, PASSWORD_STRENGTH_COMMON, true)) {
        $score = 0;
    }

    $strength = $score < 45 ? "Weak" : ($score < 70 ? "Fair" : "Strong");
    return ["strength" => $strength, "tip" => $tip];
}

/** null when the password is Strong, otherwise the message to show the user. */
function passwordStrengthError(string $password): ?string
{
    $rating = passwordStrengthRating($password);
    if ($rating["strength"] === "Strong") {
        return null;
    }
    return "Password is too weak. " . ($rating["tip"] !== "" ? $rating["tip"] : "Make it longer or less predictable.");
}