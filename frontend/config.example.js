// Copy this file to config.js for local testing. Do NOT commit config.js:
// the Logic App URLs contain a secret signature (sig=...).
// On GitHub, the pipeline builds config.js from repository secrets instead.
//
// Paste each URL exactly as the Logic App designer shows it, keeping the
// {claimId} and {id} placeholders; the page fills them in.
window.STORMCLAIM_CONFIG = {
  MOCK: false, // true = try the page in the browser only, without Azure

  IUPS_URL: "", // POST   .../paths/invoke/claims/{claimId}/evidence?api-version=...&sig=...
  RAI_URL:  "", // GET    .../paths/invoke/claims/{claimId}/evidence?api-version=...&sig=...
  RIPS_URL: "", // GET    .../paths/invoke/claims/{claimId}/evidence/{id}?api-version=...&sig=...
  UIPS_URL: "", // PUT    .../paths/invoke/claims/{claimId}/evidence/{id}?api-version=...&sig=...
  DIPS_URL: "", // DELETE .../paths/invoke/claims/{claimId}/evidence/{id}?api-version=...&sig=...

  APPINSIGHTS_CONNECTION_STRING: "", // Application Insights > Overview > Connection String

  USER_ID: 20871,       // demo signed-in user (Customer ID in Azure SQL design)
  USER_NAME: "A. Khan"
};
