<#
  SurfSync Mail - local end-to-end API test.

  Runs against your LOCAL dev server only (http://localhost:3000 by default). It refuses any other host.
  It creates test data in your local database, all on a new domain named ss<timestamp>.test:
  one company, its admin, one employee mailbox, one message, and some contacts/events that it deletes again.
  It does not use Razorpay and does not send real email.

  Usage (from the project folder, with `npm run dev` running in another terminal):
    powershell -ExecutionPolicy Bypass -File scripts\test-local-api.ps1 -AdminEmail you@example.com
  You are asked for the super admin password (SUPER_ADMIN_PASSWORD in .env.local). It is not stored.
#>
param(
  [Parameter(Mandatory = $true)][string]$AdminEmail,
  [string]$BaseUrl = "http://localhost:3000"
)

$ErrorActionPreference = "Stop"
$uri = [Uri]$BaseUrl
if (@("localhost", "127.0.0.1", "[::1]") -notcontains $uri.Host) {
  Write-Host "Refusing to run against $BaseUrl. This script is for the local dev server only." -ForegroundColor Red
  exit 2
}

if ($env:SS_ADMIN_PASSWORD) {
  $AdminPassword = $env:SS_ADMIN_PASSWORD
} else {
  $secure = Read-Host "Super admin password" -AsSecureString
  $AdminPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}

$script:Results = New-Object System.Collections.ArrayList

function Invoke-Api {
  param([string]$Method, [string]$Path, $Body = $null, [string]$Token = "")
  $headers = @{}
  if ($Token) { $headers["Authorization"] = "Bearer $Token" }
  $params = @{ Uri = "$BaseUrl$Path"; Method = $Method; Headers = $headers; UseBasicParsing = $true; ContentType = "application/json" }
  if ($null -ne $Body) {
    $params["Body"] = [System.Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Body -Depth 10 -Compress))
  }
  $status = 0
  $text = ""
  try {
    $response = Invoke-WebRequest @params
    $status = [int]$response.StatusCode
    $text = $response.Content
  } catch {
    $raw = $_.Exception.Response
    if ($null -eq $raw) {
      Write-Host "Could not reach $BaseUrl. Is 'npm run dev' running?" -ForegroundColor Red
      exit 2
    }
    $status = [int]$raw.StatusCode
    $reader = New-Object System.IO.StreamReader($raw.GetResponseStream())
    $text = $reader.ReadToEnd()
  }
  $json = $null
  try { $json = $text | ConvertFrom-Json } catch { $json = $null }
  return [pscustomobject]@{ Status = $status; Json = $json; Text = $text }
}

function Test-Step {
  param([string]$Name, $Response, [int[]]$Expect)
  $ok = $Expect -contains $Response.Status
  $note = ""
  if (-not $ok -and $null -ne $Response.Json -and $Response.Json.message) { $note = [string]$Response.Json.message }
  [void]$script:Results.Add([pscustomobject]@{
      Result   = $(if ($ok) { "PASS" } else { "FAIL" })
      Step     = $Name
      Expected = ($Expect -join "/")
      Got      = $Response.Status
      Note     = $note
    })
  $color = $(if ($ok) { "Green" } else { "Red" })
  Write-Host ("{0}  {1}  (expected {2}, got {3}) {4}" -f $(if ($ok) { "PASS" } else { "FAIL" }), $Name, ($Expect -join "/"), $Response.Status, $note) -ForegroundColor $color
  return $ok
}

function Stop-Run([string]$Reason) {
  Write-Host "Stopping: $Reason" -ForegroundColor Red
  Show-Summary
  exit 1
}

function Show-Summary {
  $failed = @($script:Results | Where-Object { $_.Result -eq "FAIL" })
  Write-Host ""
  Write-Host ("{0} steps, {1} passed, {2} failed" -f $script:Results.Count, ($script:Results.Count - $failed.Count), $failed.Count)
  if ($failed.Count -gt 0) { $failed | Format-Table -AutoSize | Out-String | Write-Host }
}

$stamp = Get-Date -Format "MMddHHmmss"
$domain = "ss$stamp.test"
$companyAdminEmail = "admin@$domain"
$employeeEmail = "ada@$domain"
$senderEmail = "bob@$domain"
$aliasEmail = "sales@$domain"
Write-Host "Test domain: $domain" -ForegroundColor Cyan

# ---------------------------------------------------------------- public + super admin login
$r = Invoke-Api GET "/api/plans"
if (-not (Test-Step "Public plans list" $r 200)) { Stop-Run "the API cannot read the database (check MySQL login in .env.local)" }
$planId = $r.Json.plans[0].planId

$r = Invoke-Api POST "/api/auth/login" @{ email = $AdminEmail; password = $AdminPassword }
if (-not (Test-Step "Super admin login" $r 200)) { Stop-Run "super admin login failed" }
$adminToken = $r.Json.token

Test-Step "Me (super admin)" (Invoke-Api GET "/api/auth/me" $null $adminToken) 200 | Out-Null
Test-Step "Me without token -> 401" (Invoke-Api GET "/api/auth/me") 401 | Out-Null
Test-Step "Me with forged token -> 401" (Invoke-Api GET "/api/auth/me" $null "a.b.c") 401 | Out-Null

Test-Step "Admin settings read" (Invoke-Api GET "/api/admin/settings" $null $adminToken) 200 | Out-Null
Test-Step "Admin settings save" (Invoke-Api PUT "/api/admin/settings" @{ supportEmail = "support@$domain"; gracePeriodDays = 7 } $adminToken) 200 | Out-Null
Test-Step "Admin settings unknown key -> 400" (Invoke-Api PUT "/api/admin/settings" @{ notASetting = 1 } $adminToken) 400 | Out-Null

# ---------------------------------------------------------------- create company (no payment)
$r = Invoke-Api POST "/api/admin/companies" @{ companyName = "Local Test $stamp"; adminName = "Local Admin"; adminEmail = $companyAdminEmail; planId = $planId; billingCycle = "monthly" } $adminToken
if (-not (Test-Step "Admin create company" $r 201)) { Stop-Run "company could not be created" }
$companyId = $r.Json.company.companyId
$companyAdminPassword = $r.Json.temporaryPassword
Test-Step "Admin create company duplicate -> 409" (Invoke-Api POST "/api/admin/companies" @{ companyName = "Dup"; adminName = "Dup Admin"; adminEmail = $companyAdminEmail; planId = $planId } $adminToken) 409 | Out-Null

# ---------------------------------------------------------------- company admin
$r = Invoke-Api POST "/api/auth/login" @{ email = $companyAdminEmail; password = $companyAdminPassword }
if (-not (Test-Step "Company admin login" $r 200)) { Stop-Run "company admin login failed" }
$companyToken = $r.Json.token

Test-Step "Workspace account read" (Invoke-Api GET "/api/workspace/account" $null $companyToken) 200 | Out-Null
Test-Step "Workspace account update" (Invoke-Api PUT "/api/workspace/account" @{ name = "Local Admin Updated"; phone = "+91 98765 43210" } $companyToken) 200 | Out-Null
Test-Step "Company dashboard (existing)" (Invoke-Api GET "/api/company/dashboard" $null $companyToken) 200 | Out-Null

Test-Step "Add domain (existing)" (Invoke-Api POST "/api/domains" @{ domain = $domain } $companyToken) 201 | Out-Null
$r = Invoke-Api POST "/api/domains/verify" @{ domain = $domain } $companyToken
Test-Step "Verify .test domain (existing)" $r 200 | Out-Null
if (-not $r.Json.verified) { Stop-Run ".test domains verify only when the server runs with 'npm run dev' (not production mode)" }

$r = Invoke-Api POST "/api/workspace/team/invite" @{ email = $employeeEmail; name = "Ada Test" } $companyToken
if (-not (Test-Step "Team invite (creates mailbox)" $r 201)) { Stop-Run "employee mailbox could not be created" }
$employeePassword = $r.Json.temporaryPassword
Test-Step "Team invite same email -> 409" (Invoke-Api POST "/api/workspace/team/invite" @{ email = $employeeEmail } $companyToken) 409 | Out-Null
$r = Invoke-Api POST "/api/workspace/team/invite" @{ email = $senderEmail; name = "Bob Test" } $companyToken
if (-not (Test-Step "Team invite second employee" $r 201)) { Stop-Run "second mailbox could not be created" }
$senderPassword = $r.Json.temporaryPassword

Test-Step "Company mailboxes list" (Invoke-Api GET "/api/company/mailboxes" $null $companyToken) 200 | Out-Null

$r = Invoke-Api POST "/api/workspace/aliases" @{ alias = $aliasEmail; mailbox = $employeeEmail } $companyToken
Test-Step "Create alias" $r 201 | Out-Null
$aliasId = $r.Json.alias.aliasId
Test-Step "Create alias duplicate -> 409" (Invoke-Api POST "/api/workspace/aliases" @{ alias = $aliasEmail; mailbox = $employeeEmail } $companyToken) 409 | Out-Null
Test-Step "Alias on unverified domain -> 409" (Invoke-Api POST "/api/workspace/aliases" @{ alias = "x@other-$domain"; mailbox = $employeeEmail } $companyToken) 409 | Out-Null
Test-Step "List aliases" (Invoke-Api GET "/api/workspace/aliases" $null $companyToken) 200 | Out-Null
Test-Step "Delete alias" (Invoke-Api DELETE "/api/workspace/aliases/$aliasId" $null $companyToken) 200 | Out-Null
Test-Step "Delete alias again -> 404" (Invoke-Api DELETE "/api/workspace/aliases/$aliasId" $null $companyToken) 404 | Out-Null
Test-Step "Workspace billing" (Invoke-Api GET "/api/workspace/billing" $null $companyToken) 200 | Out-Null

# ---------------------------------------------------------------- employee webmail
$r = Invoke-Api POST "/api/auth/login" @{ email = $employeeEmail; password = $employeePassword }
if (-not (Test-Step "Employee login" $r 200)) { Stop-Run "employee login failed" }
$employeeToken = $r.Json.token

$r = Invoke-Api POST "/api/auth/login" @{ email = $senderEmail; password = $senderPassword }
if (-not (Test-Step "Second employee login" $r 200)) { Stop-Run "second employee login failed" }
$senderToken = $r.Json.token
Test-Step "Bob sends mail to Ada (existing)" (Invoke-Api POST "/api/mail/send" @{ to = $employeeEmail; subject = "Local test $stamp"; body = "Hello from the test script." } $senderToken) 201 | Out-Null
Test-Step "Bob's Sent list (existing)" (Invoke-Api POST "/api/mail/list" @{ folder = "sent" } $senderToken) 200 | Out-Null
Test-Step "Webmail folders" (Invoke-Api GET "/api/webmail/folders" $null $employeeToken) 200 | Out-Null
$r = Invoke-Api POST "/api/mail/list" @{ folder = "inbox" } $employeeToken
Test-Step "Inbox list (existing, with flags)" $r 200 | Out-Null
$messageId = $null
if ($r.Json.messages.Count -gt 0) { $messageId = $r.Json.messages[0].messageId }
if (-not $messageId) { Stop-Run "no inbox message to update" }
Test-Step "Bob cannot read Ada's message -> 404" (Invoke-Api POST "/api/mail/read" @{ messageId = $messageId } $senderToken) 404 | Out-Null
Test-Step "Bob cannot star Ada's message -> 404" (Invoke-Api POST "/api/mail/update" @{ messageIds = @($messageId); action = "star" } $senderToken) 404 | Out-Null

foreach ($step in @(
    @{ n = "Mark read"; b = @{ messageIds = @($messageId); action = "read" } },
    @{ n = "Star"; b = @{ messageIds = @($messageId); action = "star" } },
    @{ n = "Mark important"; b = @{ messageIds = @($messageId); action = "important" } },
    @{ n = "Add label"; b = @{ messageIds = @($messageId); action = "label"; label = "Clients" } },
    @{ n = "Move to spam"; b = @{ messageIds = @($messageId); action = "move"; folder = "spam" } },
    @{ n = "Move back to inbox"; b = @{ messageIds = @($messageId); action = "move"; folder = "inbox" } },
    @{ n = "Delete (to Trash)"; b = @{ messageIds = @($messageId); action = "delete" } },
    @{ n = "Restore from Trash"; b = @{ messageIds = @($messageId); action = "restore" } }
  )) {
  Test-Step "Mail update: $($step.n)" (Invoke-Api POST "/api/mail/update" $step.b $employeeToken) 200 | Out-Null
}
Test-Step "Mail update: received mail to Sent -> 400" (Invoke-Api POST "/api/mail/update" @{ messageIds = @($messageId); action = "move"; folder = "sent" } $employeeToken) 400 | Out-Null
Test-Step "Mail update: bad action -> 400" (Invoke-Api POST "/api/mail/update" @{ messageIds = @($messageId); action = "explode" } $employeeToken) 400 | Out-Null
$r = Invoke-Api POST "/api/mail/read" @{ messageId = $messageId } $employeeToken
Test-Step "Read message (existing, flags)" $r 200 | Out-Null
if ($r.Json.message -and -not $r.Json.message.isStarred) { Write-Host "WARN  message is not starred after the star step" -ForegroundColor Yellow }
Test-Step "Delete to Trash" (Invoke-Api POST "/api/mail/update" @{ messageIds = @($messageId); action = "delete" } $employeeToken) 200 | Out-Null
$r = Invoke-Api POST "/api/mail/update" @{ messageIds = @($messageId); action = "delete" } $employeeToken
Test-Step "Delete from Trash (permanent)" $r 200 | Out-Null

$r = Invoke-Api POST "/api/webmail/contacts" @{ name = "Grace Hopper"; email = "grace@example.org"; organization = "Navy" } $employeeToken
Test-Step "Add contact" $r 201 | Out-Null
$contactId = $r.Json.contact.contactId
Test-Step "Add contact duplicate email -> 409" (Invoke-Api POST "/api/webmail/contacts" @{ name = "Grace again"; email = "grace@example.org" } $employeeToken) 409 | Out-Null
Test-Step "Add contact bad email -> 400" (Invoke-Api POST "/api/webmail/contacts" @{ name = "Bad"; email = "not-an-email" } $employeeToken) 400 | Out-Null
Test-Step "List contacts" (Invoke-Api GET "/api/webmail/contacts?q=grace" $null $employeeToken) 200 | Out-Null
Test-Step "Edit contact" (Invoke-Api PUT "/api/webmail/contacts/$contactId" @{ favorite = $true; phone = "+91 90000 00000" } $employeeToken) 200 | Out-Null
Test-Step "Delete contact" (Invoke-Api DELETE "/api/webmail/contacts/$contactId" $null $employeeToken) 200 | Out-Null
Test-Step "Delete contact again -> 404" (Invoke-Api DELETE "/api/webmail/contacts/$contactId" $null $employeeToken) 404 | Out-Null

$r = Invoke-Api POST "/api/webmail/calendar/events" @{ title = "Team sync"; startAt = "2026-12-01T10:00:00+05:30"; endAt = "2026-12-01T10:30:00+05:30"; location = "Room 2" } $employeeToken
Test-Step "Add event" $r 201 | Out-Null
$eventId = $r.Json.event.eventId
Test-Step "Add event ending before start -> 400" (Invoke-Api POST "/api/webmail/calendar/events" @{ title = "Bad"; startAt = "2026-12-01T10:00:00Z"; endAt = "2026-12-01T09:00:00Z" } $employeeToken) 400 | Out-Null
Test-Step "List events in range" (Invoke-Api GET "/api/webmail/calendar/events?from=2026-11-01T00:00:00Z&to=2026-12-31T23:59:59Z" $null $employeeToken) 200 | Out-Null
Test-Step "Edit event" (Invoke-Api PUT "/api/webmail/calendar/events/$eventId" @{ title = "Team sync (moved)" } $employeeToken) 200 | Out-Null
Test-Step "Delete event" (Invoke-Api DELETE "/api/webmail/calendar/events/$eventId" $null $employeeToken) 200 | Out-Null

Test-Step "Save webmail settings" (Invoke-Api PUT "/api/webmail/settings" @{ displayName = "Ada T"; signature = "Regards,`nAda"; preferences = @{ theme = "dark"; pageSize = 50 } } $employeeToken) 200 | Out-Null
Test-Step "Webmail settings bad preference -> 400" (Invoke-Api PUT "/api/webmail/settings" @{ preferences = @{ theme = "purple" } } $employeeToken) 400 | Out-Null
Test-Step "Read webmail settings" (Invoke-Api GET "/api/webmail/settings" $null $employeeToken) 200 | Out-Null

# ---------------------------------------------------------------- role isolation
Test-Step "Employee -> admin API is refused (403)" (Invoke-Api GET "/api/admin/domains" $null $employeeToken) 403 | Out-Null
Test-Step "Company admin -> webmail API is refused (403)" (Invoke-Api GET "/api/webmail/folders" $null $companyToken) 403 | Out-Null
Test-Step "Employee -> company API is refused (403)" (Invoke-Api GET "/api/company/mailboxes" $null $employeeToken) 403 | Out-Null

# ---------------------------------------------------------------- super admin lists
Test-Step "Admin all domains" (Invoke-Api GET "/api/admin/domains?q=$domain" $null $adminToken) 200 | Out-Null
Test-Step "Admin all mailboxes" (Invoke-Api GET "/api/admin/mailboxes?companyId=$companyId" $null $adminToken) 200 | Out-Null
Test-Step "Admin billing" (Invoke-Api GET "/api/admin/billing" $null $adminToken) 200 | Out-Null
Test-Step "Admin reports" (Invoke-Api GET "/api/admin/reports?months=6" $null $adminToken) 200 | Out-Null
Test-Step "Admin audit logs" (Invoke-Api GET "/api/admin/audit-logs?companyId=$companyId" $null $adminToken) 200 | Out-Null
Test-Step "Admin company detail" (Invoke-Api GET "/api/admin/companies/$companyId" $null $adminToken) 200 | Out-Null
Test-Step "Admin company detail unknown -> 404" (Invoke-Api GET "/api/admin/companies/cmp_doesnotexist" $null $adminToken) 404 | Out-Null
Test-Step "Admin companies list (existing)" (Invoke-Api GET "/api/admin/companies" $null $adminToken) 200 | Out-Null
Test-Step "Admin dashboard (existing)" (Invoke-Api GET "/api/admin/dashboard" $null $adminToken) 200 | Out-Null

# ---------------------------------------------------------------- suspension
Test-Step "Suspend company (existing)" (Invoke-Api POST "/api/admin/companies/status" @{ companyId = $companyId; status = "suspended" } $adminToken) 200 | Out-Null
Test-Step "Employee login while suspended -> 403" (Invoke-Api POST "/api/auth/login" @{ email = $employeeEmail; password = $employeePassword }) 403 | Out-Null
Test-Step "Webmail while suspended -> 409" (Invoke-Api GET "/api/webmail/folders" $null $employeeToken) 409 | Out-Null
Test-Step "Restore company (existing)" (Invoke-Api POST "/api/admin/companies/status" @{ companyId = $companyId; status = "active" } $adminToken) 200 | Out-Null
Test-Step "Employee login after restore" (Invoke-Api POST "/api/auth/login" @{ email = $employeeEmail; password = $employeePassword }) 200 | Out-Null

# ---------------------------------------------------------------- password change and logout
$newPassword = "Local$($stamp)x9"
Test-Step "Change password wrong current -> 400" (Invoke-Api POST "/api/auth/change-password" @{ currentPassword = "wrong-pass1"; newPassword = $newPassword } $employeeToken) 400 | Out-Null
$r = Invoke-Api POST "/api/auth/change-password" @{ currentPassword = $employeePassword; newPassword = $newPassword } $employeeToken
Test-Step "Change password" $r 200 | Out-Null
$freshToken = $r.Json.token
Test-Step "Old token after password change -> 401" (Invoke-Api GET "/api/auth/me" $null $employeeToken) 401 | Out-Null
Test-Step "Old token on existing mail API -> 401" (Invoke-Api POST "/api/mail/list" @{ folder = "inbox" } $employeeToken) 401 | Out-Null
Test-Step "New token works" (Invoke-Api GET "/api/auth/me" $null $freshToken) 200 | Out-Null
Test-Step "Logout" (Invoke-Api POST "/api/auth/logout" $null $freshToken) 200 | Out-Null
Test-Step "Token after logout -> 401" (Invoke-Api GET "/api/auth/me" $null $freshToken) 401 | Out-Null
Test-Step "Company admin logout everywhere" (Invoke-Api POST "/api/auth/logout" @{ allSessions = $true } $companyToken) 200 | Out-Null
Test-Step "Company token after logout -> 401" (Invoke-Api GET "/api/company/dashboard" $null $companyToken) 401 | Out-Null
Test-Step "Super admin logout" (Invoke-Api POST "/api/auth/logout" $null $adminToken) 200 | Out-Null

Show-Summary
Write-Host "Test data left in the local database is on domain $domain (company $companyId)." -ForegroundColor Cyan
if (@($script:Results | Where-Object { $_.Result -eq "FAIL" }).Count -gt 0) { exit 1 }
exit 0
