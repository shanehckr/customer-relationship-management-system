<!DOCTYPE html>
<html lang="en">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= htmlspecialchars((string) $_SESSION["role_name"], ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8") ?> Dashboard</title>

    <!-- LEAVE = LOGOUT. If the user leaves this page (Back to the New Tab page, another site, ...) and later comes
         back with the Back / Forward button, the session is ended and the login page opens.
         - A refresh (F5) is NOT a leave: the flag is cleared again on the next load.
         - Back presses that only hit the logout guard (see the "Confirm Logout" script below) are not a leave either.
         - The flag lives in sessionStorage, so it only affects this browser tab (other tabs stay logged in).
         Also: when an old copy of the page comes back from the browser history, ask the server if the session is alive. -->
    <script>
        (function () {
            var KEY = "crmLeftApp";
            var nav = performance.getEntriesByType("navigation")[0];
            var type = nav ? nav.type : "";
            var level = function () { return history.state && history.state.crmBackGuard ? history.state.level : 0; };
            var left = false;
            try { left = sessionStorage.getItem(KEY) === "1"; sessionStorage.removeItem(KEY); } catch (e) { /* storage blocked */ }

            function forceLogout() {
                document.documentElement.style.visibility = "hidden";   // no flash of the dashboard
                window.location.replace("logout.php");
            }

            // 1) Came back with Back / Forward after leaving -> log in again.
            if (left && type === "back_forward" && level() === 0) { forceLogout(); return; }

            // 2) Remember that this page is being left (the next load clears it again, e.g. after F5).
            window.addEventListener("pagehide", function () {
                try { sessionStorage.setItem(KEY, "1"); } catch (e) { /* storage blocked */ }
            });

            window.addEventListener("pageshow", function (event) {
                if (event.persisted) {                       // restored from the browser's back-forward cache
                    try { sessionStorage.removeItem(KEY); } catch (e) { /* storage blocked */ }
                    if (level() === 0) forceLogout(); else window.location.reload();
                    return;
                }
                if (type !== "back_forward") return;
                // Old copy from the history: make sure the session still exists on the server.
                fetch("session-check.php", { cache: "no-store", credentials: "same-origin" })
                    .then(function (response) {
                        if (response.status === 401) window.location.replace("login.php");
                    })
                    .catch(function () { /* offline: leave the page as it is */ });
            });
        })();
    </script>

    <!-- Restore the collapsed sidebar state before rendering. -->
    <script>
        (function () {
            if (localStorage.getItem('sidebarCollapsed') === 'true') {
                document.documentElement.classList.add('sidebar-is-collapsed');
            }
        })();
    </script>


    <!-- Sync display values with the authenticated session. -->
    <script>
        // These values control display only; PHP still enforces authorization.
        localStorage.setItem(
            "userRole",
            <?= json_encode(
                $_SESSION["role_name"],
                JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
            ) ?>
        );

        localStorage.setItem(
            "userName",
            <?= json_encode(
                $_SESSION["full_name"],
                JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
            ) ?>
        );
    </script>


    <!-- Apply the role class before rendering to prevent a sidebar flash. -->
    <script>
        (function () {
            var r = (localStorage.getItem('userRole') || 'admin').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (r === 'cs' || r === 'cs staff' || r === 'customer service staff') r = 'customer service';
            if (r === 'sales') r = 'sales staff';
            document.documentElement.classList.add('role-' + r.replace(/\s+/g, '-'));
        })();
    </script>
    <style>
        /* Hide items that do not allow this role; "all" is visible to everyone. */
        html.role-admin .nav-item[data-role]:not([data-role="all"]):not([data-role*="admin"]),
        html.role-manager .nav-item[data-role]:not([data-role="all"]):not([data-role*="manager"]),
        html.role-customer-service .nav-item[data-role]:not([data-role="all"]):not([data-role*="customer service"]),
        html.role-sales-staff .nav-item[data-role]:not([data-role="all"]):not([data-role*="sales staff"]) {
            display: none !important;
        }

        /* Customer sees only "all" items and items whose data-role is exactly "customer".
           (Exact match on purpose: *="customer" would also match "customer service".)
           Staff rules above already hide data-role="customer" items from staff. */
        html.role-customer .nav-item:not([data-role="all"]):not([data-role="customer"]) {
            display: none !important;
        }

        /* navbar.js fills in the subtitle, user name, and role. */
        html:not(.role-ready) .brand-subtitle,
        html:not(.role-ready) #dropdownUserName,
        html:not(.role-ready) #dropdownUserRole {
            visibility: hidden !important;
        }
    </style>
    <script>
        // Show the text if navbar.js fails to initialize.
        setTimeout(function () { document.documentElement.classList.add('role-ready'); }, 1500);
    </script>

    
    <link href="all-pages-css/bootstrap/bootstrap.min.css?v=5.3.3" rel="stylesheet">
    <!-- Bootstrap Icons: loaded locally so icons still show without internet.
         Files live in all-pages-css/bootstrap-icons/ (bootstrap-icons.min.css + fonts/ folder). -->
    <link rel="stylesheet" href="all-pages-css/bootstrap-icons/bootstrap-icons.min.css?v=1.11.3">

    
    <link rel="stylesheet" href="all-pages-css/stylesheet-login.css">
    <link rel="stylesheet" href="all-pages-css/navbar.css?v=7">
    <link rel="stylesheet" href="all-pages-css/all-pages.css?v=55">
    <link rel="stylesheet" href="all-pages-css/Notification.css">
    <link rel="stylesheet" href="all-pages-css/toast.css?v=2">
    
    
   
    <script src="all-pages-js/theme.js"></script>
    <style>
        /* "Settings" link in the customer's profile menu */
        .settings-action-btn { padding: 10px 14px; height: 42px; display: flex; align-items: center; gap: 10px; text-decoration: none;
            color: var(--text-main); font-size: 13px; font-weight: 600; border-top: 1px solid var(--border-color); }
        .settings-action-btn:first-of-type { border-top: 0; }
        .settings-action-btn:hover { background: rgba(43, 182, 115, 0.12); color: var(--text-main); }
        .settings-action-icon { width: 16px; height: 16px; object-fit: contain; flex-shrink: 0; }
        html.dark-mode .settings-action-icon { filter: brightness(0) invert(1); }
    </style>
</head>

<body>

    <div class="crm-layout">

        
        <aside class="crm-sidebar" id="crmSidebar">
            <div class="sidebar-header d-flex align-items-center justify-content-between px-3">
                <div class="brand-group">
                    <h1 class="brand-title m-0 fw-bold">ESPINOSILLA'S<br>KAINAN</h1>
                </div>
                <button class="btn p-0 border-0 burger-toggle-btn" id="burgerToggle"
                    aria-label="Toggle Sidebar Navigation">
                    <i class="bi bi-list fs-2"></i>
                </button>
            </div>

            <!-- data-role controls sidebar visibility; dashboard and report files are role-specific. -->
            <nav class="sidebar-nav px-2">
                <ul class="nav flex-column">
                    <li class="nav-item" data-role="admin, manager, customer service, sales staff">
                        <a href="#" onclick="loadPage('dashboard', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/dashboard-icon.svg" class="sidebar-icon" alt="Dashboard Icon">
                            <span class="nav-text ms-3">Dashboard</span>
                        </a>
                    </li>

                    <!-- Customer menu: only visible to the Customer role.
                         Icon files go in the icons/ folder with these exact names. -->
                         <li class="nav-item" data-role="customer">
                        <a href="#" onclick="loadPage('customer-home.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/home-icon.svg" class="sidebar-icon" alt="Home Icon">
                            <span class="nav-text ms-3">Home</span>
                        </a>
                    </li>
                    <li class="nav-item" data-role="customer">
                        <a href="#" onclick="loadPage('customer-inquiries.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/inquiries-icon.svg" class="sidebar-icon" alt="Inquiries Icon">
                            <span class="nav-text ms-3">My Inquiries</span>
                        </a>
                        </li>
                    <li class="nav-item" data-role="customer">
                        <a href="#" onclick="loadPage('customer-bookings.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/bookings-icon.svg" class="sidebar-icon" alt="Bookings Icon">
                            <span class="nav-text ms-3">My Bookings</span>
                        </a>
                    </li>
                    <li class="nav-item" data-role="customer">
                        <a href="#" onclick="loadPage('customer-inbox.html', this); return false;" class="nav-link d-flex align-items-center">
                             <img src="icons/inbox-icon.svg" class="sidebar-icon" alt="Inbox Icon">
                                <span class="nav-text ms-3">Inbox</span>
                    </a>
                </li>

                    <!-- Sales Staff menu: Catering Operations, followed by Inbox and Reports.
                         Page files go in html-content-navbar/ with these exact names. -->
                    <li class="nav-item nav-group" data-role="sales staff">
                        <button type="button" class="nav-link nav-group-toggle" title="Catering Operations"
                            aria-expanded="false" aria-controls="navGroupCatering">
                            <img src="icons/catering-operations-icon.svg" class="sidebar-icon" alt="Catering Operations Icon">
                            <span class="nav-text ms-3">Catering Operations</span>
                            <i class="bi bi-chevron-down nav-chevron" aria-hidden="true"></i>
                        </button>
                        <div class="nav-submenu" id="navGroupCatering">
                            <ul class="nav-submenu-list">
                                <li class="nav-item" data-role="sales staff">
                                    <a href="#" onclick="loadPage('sales-available.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">Available Inquiries</span></a>
                                </li>
                                <li class="nav-item" data-role="sales staff">
                                    <a href="#" onclick="loadPage('sales-inquiries.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">My Inquiries</span></a>
                                </li>
                                <li class="nav-item" data-role="sales staff">
                                    <a href="#" onclick="loadPage('sales-bookings.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">Bookings</span></a>
                                </li>
                                <li class="nav-item" data-role="sales staff">
                                    <a href="#" onclick="loadPage('admin-manager-sales-calendar.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">Calendar</span></a>
                                </li>
                            </ul>
                        </div>
                    </li>
                    <!-- Admin + Manager menu: Customers, Catering Operations (dropdown), Inbox, then the shared Tickets / Reports,
                         then Menu Management. Page files go in html-content-navbar/ with these exact names. -->
                    <li class="nav-item" data-role="admin, manager">
                        <a href="#" onclick="loadPage('manager-admin-customers.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/contacts-icon.svg" class="sidebar-icon" alt="Customers Icon">
                            <span class="nav-text ms-3">Customers</span>
                        </a>
                    </li>
                    <li class="nav-item nav-group" data-role="admin, manager">
                        <button type="button" class="nav-link nav-group-toggle" title="Catering Operations"
                            aria-expanded="false" aria-controls="navGroupManagerCatering">
                            <img src="icons/catering-operations-icon.svg" class="sidebar-icon" alt="Catering Operations Icon">
                            <span class="nav-text ms-3">Catering Operations</span>
                            <i class="bi bi-chevron-down nav-chevron" aria-hidden="true"></i>
                        </button>
                        <div class="nav-submenu" id="navGroupManagerCatering">
                            <ul class="nav-submenu-list">
                                <li class="nav-item" data-role="admin, manager">
                                    <a href="#" onclick="loadPage('manager-admin-inquiries.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">Inquiries</span></a>
                                </li>
                                <li class="nav-item" data-role="admin, manager">
                                    <a href="#" onclick="loadPage('manager-admin-bookings.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">Bookings</span></a>
                                </li>
                                <li class="nav-item" data-role="admin, manager">
                                    <a href="#" onclick="loadPage('admin-manager-sales-calendar.html', this); return false;"
                                        class="nav-link nav-sublink"><span class="nav-sub-text">Calendar</span></a>
                                </li>
                            </ul>
                        </div>
                    </li>
                    <!-- Manager Inbox sits before Tickets; the Sales / CS Inbox sits after Tickets. -->
                    <li class="nav-item" data-role="admin, manager">
                        <a href="#" onclick="loadPage('inbox', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/inbox-icon.svg" class="sidebar-icon" alt="Inbox Icon">
                            <span class="nav-text ms-3">Inbox</span>
                        </a>
                    </li>

                    <li class="nav-item" data-role="admin, manager, customer service">
                        <a href="#" onclick="loadPage('manager-admin-ticket.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/tickets-icon.svg" class="sidebar-icon" alt="Tickets Icon">
                            <span class="nav-text ms-3">Tickets</span>
                        </a>
                    </li>
                    <!-- Staff Inbox: shared by Sales Staff and Customer Service, role-specific page file. -->
                    <li class="nav-item" data-role="sales staff, customer service">
                        <a href="#" onclick="loadPage('inbox', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/inbox-icon.svg" class="sidebar-icon" alt="Inbox Icon">
                            <span class="nav-text ms-3">Inbox</span>
                        </a>
                    </li>

                    <li class="nav-item" data-role="admin, manager, sales staff, customer service">
                        <a href="#" onclick="loadPage('reports', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/report-icon.svg" class="sidebar-icon" alt="Reports Icon">
                            <span class="nav-text ms-3">Reports</span>
                        </a>
                    </li>
                    <li class="nav-item" data-role="admin, manager">
                        <a href="#" onclick="loadPage('manager-admin-menu-management.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/menu-management-icon.svg" class="sidebar-icon" alt="Menu Management Icon">
                            <span class="nav-text ms-3">Menu Management</span>
                        </a>
                    </li>
                    <li class="nav-item" data-role="admin, manager">
                        <a href="#" onclick="loadPage('settings-pages.html', this); return false;"
                            class="nav-link d-flex align-items-center">
                            <img src="icons/settings-icon.svg" class="sidebar-icon" alt="Settings Icon">
                            <span class="nav-text ms-3">Settings</span>
                        </a>
                    </li>
                </ul>
            </nav>
        </aside>

        
        <div class="crm-main-content d-flex flex-column flex-grow-1">

            
            <header class="top-navbar d-flex align-items-center justify-content-end px-4">
                <div class="top-navbar-actions d-flex align-items-center gap-3 gap-md-4">

                    
                    <button type="button" class="theme-toggle-header border-0 bg-transparent p-0" id="themeToggle"
                        aria-label="Toggle theme">
                        <img src="icons/sun-icon.svg" class="sun-icon" alt="Sun Icon">
                        <img src="icons/moon-icon.svg" class="moon-icon" alt="Moon Icon">
                    </button>

                    
                    <button class="btn-icon position-relative border-0 bg-transparent p-0" id="notificationBell"
                        aria-label="Notifications">
                        <span class="bell-icon-wrap position-relative d-inline-flex">
                            <i class="bi bi-bell fs-5"></i>
                            <span class="notification-badge" id="notificationDot"></span>
                        </span>
                    </button>

                    
                    <div class="dropdown">
                        <button class="user-avatar-btn border-0 d-flex align-items-center justify-content-center p-0"
                            id="userMenuDropdown" data-bs-toggle="dropdown" aria-expanded="false">
                            <?php
                            // Google-style avatar: first letter of the first name. A customer's photo is added by navbar.js.
                            $avatarName = trim((string) ($_SESSION["full_name"] ?? ""));
                            $avatarParts = preg_split("/\\s+/u", $avatarName, -1, PREG_SPLIT_NO_EMPTY) ?: [];
                            $avatarInitial = $avatarParts
                                ? mb_strtoupper(mb_substr($avatarParts[0], 0, 1, "UTF-8"), "UTF-8")
                                : "?";
                            ?>
                            <span class="user-avatar-initial" id="userAvatarInitial" aria-hidden="true"><?= htmlspecialchars($avatarInitial, ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8") ?></span>
                        </button>
                        <div class="dropdown-menu user-profile-card dropdown-menu-end shadow border-0 p-0 overflow-hidden"
                            aria-labelledby="userMenuDropdown">
                            <div class="user-info-section p-3">
                                
                                <h6 class="user-name mb-1 fw-bold" id="dropdownUserName">
                                    <?= htmlspecialchars($_SESSION["full_name"], ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8") ?>
                                </h6>
                                
                                <span class="user-role small"
                                    id="dropdownUserRole"><?= htmlspecialchars($_SESSION["role_name"], ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8") ?></span>
                            </div>
                            <?php if (strcasecmp((string) ($_SESSION["role_name"] ?? ""), "Customer") === 0) : ?>
                            <a class="settings-action-btn" href="#" onclick="loadPage('customer-settings.html'); return false;">
                                <img src="icons/settings-icon.svg" class="settings-action-icon" alt="">
                                <span>Profile Settings</span>
                            </a>
                            <?php endif; ?>
                            <!-- Confirm logout before ending the session. -->
                            <a class="logout-action-btn d-flex align-items-center gap-3 text-decoration-none"
                                id="logoutBtn" href="#logoutConfirmationModal" data-bs-toggle="modal"
                                data-bs-target="#logoutConfirmationModal" role="button">
                                <img src="icons/leave-icon.svg" class="leave-icon" alt="Logout Icon">
                                <span class="logout-text fw-semibold">Logout</span>
                            </a>
                        </div>
                    </div>

                </div>
            </header>

            
            <main class="content-body p-3 p-md-4 flex-grow-1" id="mainContentArea">
                <!-- Page content is inserted here. -->
            </main>

        </div>

    </div>

    
   <div class="modal fade" id="logoutConfirmationModal" tabindex="-1" aria-labelledby="logoutConfirmationTitle" aria-hidden="true">
    <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content custom-modal-card">
            <div class="modal-header border-0 pb-0">
                <h5 class="modal-title fw-bold" id="logoutConfirmationTitle">Confirm Logout</h5>
                <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
            </div>
            <div class="modal-body pt-3 modal-delete-text">
                Are you sure you want to log out of your account?
            </div>
            <div class="modal-footer border-0 pt-0">
                <button type="button" class="btn modal-btn-cancel px-4" data-bs-dismiss="modal">Cancel</button>
                <a href="logout.php" id="logoutConfirmBtn" class="btn modal-btn-danger px-4">Log Out</a>
            </div>
        </div>
    </div>
</div>

    
    <script src="all-pages-js/bootstrap.bundle.min.js?v=5.3.3"></script>
    <!-- ExcelJS: needed by download-export.js for a real .xlsx file (without it "Export Excel" falls back to CSV). Load it BEFORE pages.js / download-export.js. -->
    <script src="all-pages-js/exceljs.min.js?v=4.4.0"></script>
    <script src="all-pages-js/loading.js"></script>
    <script src="all-pages-js/navbar.js?v=12"></script>
    <script src="all-pages-js/toast.js?v=2"></script>
    <script src="all-pages-js/pages.js?v=33"></script>
   <script src="all-pages-js/customer-pages.js?v=19"></script>
    <script src="all-pages-js/customer-settings.js?v=2"></script>
    <script src="all-pages-js/settings.js?v=6"></script>
    <script src="all-pages-js/legal-pages.js?v=4"></script>
    <script src="all-pages-js/notification.js"></script>
    <script src="all-pages-js/download-export.js?v=3"></script>
    <script src="all-pages-js/date-picker.js?v=1" defer></script>

    <!-- Browser Back button = ask "Confirm Logout" first (same modal as the Logout menu item).
         - Back (even a fast double click): stay on the page and open the modal. Cancel / X: stay logged in.
         - Log Out: remove the extra history entries, then replace the dashboard with logout.php / login.php,
           so Back after logging out never returns to the dashboard.
         Several guard entries are used (not one), so a fast double click on Back cannot jump over the guard. -->
    <script>
        document.addEventListener("DOMContentLoaded", () => {
            const modalEl = document.getElementById("logoutConfirmationModal");
            const confirmBtn = document.getElementById("logoutConfirmBtn");
            if (!modalEl || !confirmBtn || !window.bootstrap) return;

            const logoutModal = bootstrap.Modal.getOrCreateInstance(modalEl);
            const GUARDS = 3;               // extra history entries kept in front of the real page
            let loggingOut = false;
            let armed = false;
            let guardHref = "";

            // 0 = the real page, 1..GUARDS = guard entries
            const level = () => (history.state && history.state.crmBackGuard ? history.state.level : 0);

            // Top the guard entries up to GUARDS, starting from the entry we are on now.
            const fillGuards = () => {
                guardHref = window.location.href;
                for (let i = level() + 1; i <= GUARDS; i++) {
                    history.pushState({ crmBackGuard: true, level: i }, "", guardHref);
                }
            };

            // Chrome / Edge SKIP history entries added before the user touched the page, so the guards are
            // added after the first click, key press or tap (otherwise Back would leave the site).
            const gestures = ["click", "keydown", "pointerup", "touchend"];
            const arm = () => {
                if (armed) return;
                armed = true;
                gestures.forEach((type) => window.removeEventListener(type, onGesture, true));
                fillGuards();
            };
            const onGesture = () => setTimeout(arm, 0);   // after the click's own action has finished
            if (navigator.userActivation && navigator.userActivation.hasBeenActive) {
                arm();
            } else {
                gestures.forEach((type) => window.addEventListener(type, onGesture, true));
            }

            // Arrived here by pressing Back onto an older guard entry (e.g. after a refresh): ask right away.
            const navEntry = performance.getEntriesByType("navigation")[0];
            if (navEntry && navEntry.type === "back_forward" && level() > 0) logoutModal.show();

            window.addEventListener("popstate", () => {
                if (loggingOut || !armed) return;
                // The address changed (e.g. a #link inside the app): not the Back button, leave it alone.
                if (window.location.href !== guardHref) { guardHref = window.location.href; return; }
                fillGuards();           // put the guards back, so Back asks again next time
                logoutModal.show();
            });

            confirmBtn.addEventListener("click", (event) => {
                event.preventDefault();
                loggingOut = true;
                const target = confirmBtn.getAttribute("href") || "logout.php";
                let done = false;
                const go = () => { if (done) return; done = true; window.location.replace(target); };

                const steps = level();
                if (steps > 0) {
                    // Step back over the guard entries first, then replace the real page with the login page.
                    window.addEventListener("popstate", go, { once: true });
                    setTimeout(go, 400);        // safety net
                    history.go(-steps);
                } else {
                    go();
                }
            });
        });
    </script>

    <!-- Handle sidebar collapse state. -->
    <script>
        document.addEventListener("DOMContentLoaded", () => {
            const burgerToggle = document.getElementById("burgerToggle");
            const crmSidebar = document.getElementById("crmSidebar");

            // Restore the saved sidebar state.
            const isCollapsed = localStorage.getItem("sidebarCollapsed") === "true";
            if (isCollapsed && crmSidebar) {
                crmSidebar.classList.add("collapsed");
                document.documentElement.classList.add("sidebar-is-collapsed");
            }

            if (burgerToggle && crmSidebar) {
                burgerToggle.addEventListener("click", () => {
                    crmSidebar.classList.toggle("collapsed");
                    const currentlyCollapsed = crmSidebar.classList.contains("collapsed");
                    localStorage.setItem("sidebarCollapsed", currentlyCollapsed);

                    if (currentlyCollapsed) {
                        document.documentElement.classList.add("sidebar-is-collapsed");
                    } else {
                        document.documentElement.classList.remove("sidebar-is-collapsed");
                    }
                });
            }
        });
    </script>
</body>

</html>