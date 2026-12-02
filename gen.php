<?php
// Change 'admin123' to whatever password you want to use
$plainPassword = 'Welcome@12345';

echo password_hash($plainPassword, PASSWORD_DEFAULT);
?>