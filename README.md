# StormClaim – COM682 CW2 build guide

Md Marjan Ahmed Anas (B00997296)

StormClaim lets a homeowner upload storm-damage photos and repair quotes for a claim. A claims handler can then review, edit and delete them.

**How it fits together**

```
Browser (static website in $web)
   │  REST calls (5 Logic App URLs)
   ▼
IUPS  POST   claims/{claimId}/evidence        → Blob Storage (file) + Cosmos DB (metadata)
RAI   GET    claims/{claimId}/evidence        → Cosmos DB list
RIPS  GET    claims/{claimId}/evidence/{id}   → Cosmos DB item + SAS link to the blob
UIPS  PUT    claims/{claimId}/evidence/{id}   → Cosmos DB update
DIPS  DELETE claims/{claimId}/evidence/{id}   → delete blob + delete document
GitHub Actions → deploys the website on every push   |   App Insights + Azure Monitor → monitoring
```

**What is in this folder**

| Path | What it is |
|---|---|
| `frontend/` | The website: `index.html`, `styles.css`, `app.js`, `config.example.js` |
| `.github/workflows/deploy.yml` | The CI/CD pipeline |
| `postman/StormClaim_CW2.postman_collection.json` | Tests for all 5 endpoints |
| `.gitignore` | Stops `config.js`, which holds the secret URLs, being committed |

Use the **same region for everything**. UK South is suggested.

---

## 0. Try the website first (no Azure needed)

1. Copy `frontend/config.example.js` to `frontend/config.js` and set `MOCK: true`.
2. Open `frontend/index.html` in Chrome. You can upload, edit and delete; the data is kept in the browser only.
3. Set `MOCK` back to `false` before you connect it to Azure.

## 1. Resource group

Create a resource group called `rg-stormclaim` in **UK South**.

## 2. Storage account (Lab 4/6)

1. Create a storage account, e.g. `stormclaimmarjan` (lowercase, must be unique). Choose Standard performance and **LRS**.
2. Go to **Containers** and create `evidence` with access level **Private**.
3. Go to **Data management → Static website** and set it to **Enabled**. Set the index document to `index.html` and save. Copy the **Primary endpoint**: this is your website address.
4. Go to **Access keys** and copy **Connection string** (key1). You will need it for GitHub.

## 3. Cosmos DB (Lab 6)

1. Create an **Azure Cosmos DB for NoSQL** account with capacity mode **Serverless**.
2. Open **Data Explorer → New Container**. Set:
   - Database id: `stormclaimdb`
   - Container id: `evidence`
   - **Partition key: `/claimId`**

   Why this partition key: every request is "evidence for one claim", so each claim is read from one partition. This matches the CW1 design.
3. Go to **Keys** and copy the **URI** and **Primary key**. The Logic Apps use them for the connection.

## 4. The five Logic Apps (Lab 6)

Create each one as **Logic App → Consumption** in `rg-stormclaim`. Name them `IUPS`, `RAI`, `RIPS`, `UIPS` and `DIPS`.

**Tips that save time**
- Rename every action as soon as you add it (… → Rename). The expressions below use these names: `CreateBlob`, `SaveDoc`, `ListDocs`, `GetDoc`, `MakeSAS`, `DeleteBlob`, `DeleteDoc`.
- To type an expression, click in the box, open the **Expression** (fx) tab, paste it and click **Add**.
- Connections:
  - Blob: choose the **Access key** auth type, then enter the storage account name and key.
  - Cosmos: choose **Access key**, then enter the account URI and primary key.
  - Create each connection once; the other Logic Apps can reuse it.
- **Partition key value** in the Cosmos actions must be wrapped in double quotes: type `"` then insert the expression, then type `"`.
- Save the Logic App, then copy the **HTTP URL** from the trigger. It keeps `{claimId}` and `{id}` in it. That is correct; the website fills them in.

Short name for the claim id used below (paste the whole thing each time):

```
triggerOutputs()['relativePathParameters']['claimId']
```

### 4.1 IUPS – upload (POST)

1. **Trigger: When an HTTP request is received.**
   - Method: `POST`
   - Relative path: `claims/{claimId}/evidence`
2. **Azure Blob Storage → Create blob (V2)**. Rename it to `CreateBlob`.
   - Storage account: your account
   - Folder path: `/evidence`
   - Blob name:
     ```
     concat(triggerOutputs()['relativePathParameters']['claimId'], '/', ticks(utcNow()), '-', triggerFormDataValue('FileName'))
     ```
   - Blob content: `triggerFormDataValue('File')` (same as Lab 6)
   - Advanced parameters → Content type: `triggerFormDataValue('fileType')`
3. **Azure Cosmos DB → Create or update document (V3)**. Rename it to `SaveDoc`.
   - Database ID: `stormclaimdb`
   - Collection ID: `evidence`
   - Partition key value: `"@{triggerOutputs()['relativePathParameters']['claimId']}"`
   - Document: switch the box to code view and paste:
     ```json
     {
       "id": "@{guid()}",
       "claimId": "@{triggerOutputs()['relativePathParameters']['claimId']}",
       "filePath": "@{body('CreateBlob')?['Path']}",
       "fileLocator": "@{body('CreateBlob')?['Id']}",
       "fileName": "@{triggerFormDataValue('FileName')}",
       "fileType": "@{triggerFormDataValue('fileType')}",
       "fileSizeBytes": @{int(triggerFormDataValue('fileSize'))},
       "evidenceType": "@{triggerFormDataValue('evidenceType')}",
       "caption": "@{triggerFormDataValue('caption')}",
       "userID": @{int(triggerFormDataValue('userID'))},
       "userName": "@{triggerFormDataValue('userName')}",
       "uploadedAt": "@{utcNow()}",
       "reviewStatus": "pending",
       "reviewedBy": null
     }
     ```
     `guid()` is used for `id` because the blob Id contains `/`, which is not allowed in a Cosmos id.
4. **Response**
   - Status code: `201`
   - Headers: `Access-Control-Allow-Origin` = `*`
   - Body: `body('SaveDoc')`

### 4.2 RAI – list all evidence for a claim (GET)

1. **Trigger**
   - Method: `GET`
   - Relative path: `claims/{claimId}/evidence`
2. **Get all documents (V3)**. Rename it to `ListDocs`.
   - Database: `stormclaimdb`
   - Collection: `evidence`
   - Advanced → Partition key value: `"@{triggerOutputs()['relativePathParameters']['claimId']}"`

   If your designer has no partition key box, use **Query documents (V5)** instead, with the query:
   ```
   SELECT * FROM c WHERE c.claimId = '@{triggerOutputs()['relativePathParameters']['claimId']}'
   ```
3. **Response**
   - Status: `200`
   - Header: `Access-Control-Allow-Origin` = `*`
   - Body: `body('ListDocs')`

   The website accepts either response shape.

### 4.3 RIPS – one item with a SAS link (GET)

1. **Trigger**
   - Method: `GET`
   - Relative path: `claims/{claimId}/evidence/{id}`
2. **Get a document (V3)**. Rename it to `GetDoc`.
   - Database and collection as before
   - Document ID: `triggerOutputs()['relativePathParameters']['id']`
   - Partition key value: `"@{triggerOutputs()['relativePathParameters']['claimId']}"`
3. **Azure Blob Storage → Create SAS URI by path (V2)**. Rename it to `MakeSAS`.
   - Blob path: `body('GetDoc')?['filePath']`
   - Advanced:
     - Permissions: `Read`
     - Expiry time: `addMinutes(utcNow(), 30)`
4. **Response**
   - Status: `200`
   - Header: `Access-Control-Allow-Origin` = `*`
   - Body:
     ```
     setProperty(body('GetDoc'), 'sasUrl', body('MakeSAS')?['WebUrl'])
     ```
5. **(Recommended) Not-found response.** Add a parallel **Response** after `GetDoc`. Set its **Configure run after** to *has failed* only.
   - Status: `404`
   - Same header
   - Body: `{"error":"Evidence not found"}`

   This returns a proper 404 instead of a 502.

The container stays **private**. The browser can only see a file through this 30-minute read-only link, and you should point this out in the video.

### 4.4 UIPS – update (PUT)

A browser sends a hidden **OPTIONS "preflight"** request before PUT and DELETE. Consumption Logic Apps have no CORS setting, so the workflow answers it itself.

1. **Trigger**
   - Method: **leave it empty** (any method)
   - Relative path: `claims/{claimId}/evidence/{id}`
2. **Condition**. Switch the condition box to the expression editor, or use "is equal to `true`", with:
   ```
   not(empty(triggerOutputs()?['headers']?['Access-Control-Request-Method']))
   ```
   - **True** branch: add a **Response** with status `200` and these headers:
     - `Access-Control-Allow-Origin` = `*`
     - `Access-Control-Allow-Methods` = `GET, POST, PUT, DELETE, OPTIONS`
     - `Access-Control-Allow-Headers` = `Content-Type`
   - **False** branch:
     1. **Get a document (V3)**. Rename it to `GetDoc` and fill it in as in RIPS.
     2. **Create or update document (V3)**. Rename it to `SaveDoc`.
        - Same database, collection and partition key
        - Document (one expression):
          ```
          setProperty(setProperty(setProperty(setProperty(body('GetDoc'), 'caption', coalesce(triggerBody()?['caption'], body('GetDoc')?['caption'])), 'reviewStatus', coalesce(triggerBody()?['reviewStatus'], body('GetDoc')?['reviewStatus'])), 'reviewedBy', coalesce(triggerBody()?['reviewedBy'], body('GetDoc')?['reviewedBy'])), 'updatedAt', utcNow())
          ```
          This changes only the fields that were sent; everything else stays the same.
     3. **Response**
        - Status: `200`
        - Header: `Access-Control-Allow-Origin` = `*`
        - Body: `body('SaveDoc')`

The website sends JSON like this:

```json
{ "caption": "Roof, north side - tiles missing", "reviewStatus": "reviewed", "reviewedBy": 101 }
```

`reviewStatus` is one of `pending`, `reviewed` or `more-info`.

### 4.5 DIPS – delete (DELETE)

1. **Trigger**
   - Method: **empty**
   - Relative path: `claims/{claimId}/evidence/{id}`
2. **Condition.** Use the same preflight condition and **True** response as UIPS.
3. **False** branch:
   1. **Get a document (V3)**. Rename it to `GetDoc`.
   2. **Delete blob (V2)**. Rename it to `DeleteBlob`.
      - Blob: `body('GetDoc')?['fileLocator']`
   3. **Delete a document (V3)**. Rename it to `DeleteDoc`.
      - Document ID: `triggerOutputs()['relativePathParameters']['id']`
      - Same partition key
   4. **Response**
      - Status: `204`
      - Header: `Access-Control-Allow-Origin` = `*`

## 5. Test the API with Postman

1. Import `postman/StormClaim_CW2.postman_collection.json`.
2. Click the collection, open **Variables** and paste the 5 trigger URLs into `IUPS_URL`, `RAI_URL`, `RIPS_URL`, `UIPS_URL` and `DIPS_URL`.
3. Open request **1 IUPS**, go to **Body**, and choose a JPEG in the `File` row.
4. Run requests 1 → 6 in order, or use **Run collection**. Each request has tests (status code, fields, SAS link, CORS header).
   - Request 1 saves the new id.
   - Requests 2–6 use it, and 6 checks the delete really worked.

Screenshot the green test results for the video.

## 6. Application Insights (advanced feature)

1. Create an **Application Insights** resource called `appi-stormclaim`, workspace-based. This also creates a Log Analytics workspace.
2. Copy its **Connection string**.
3. The website already loads the App Insights JavaScript SDK and records:
   - page views
   - every API call (as dependencies, with timings)
   - custom events `UploadEvidence`, `UpdateEvidence`, `DeleteEvidence` and `ListEvidence`
   - errors (as exceptions)
4. To show it in the video:
   - Open **Logs** and run `customEvents | order by timestamp desc`.
   - Then run `dependencies | summarize avg(duration) by name`.
   - Also show **Live metrics** or **Failures**.

## 7. Azure Monitor (advanced feature)

1. On each Logic App, open **Diagnostic settings → Add**:
   - tick **WorkflowRuntime** and **AllMetrics**
   - set the destination to the same Log Analytics workspace
2. On **IUPS**, open **Alerts → Create → Alert rule**:
   - Signal: **Runs Failed**
   - Condition: greater than `0`, checked every 5 minutes
   - Action group: email yourself
3. Optional: build a small **Dashboard** (or Workbook) showing *Runs Succeeded / Runs Failed* for all five Logic Apps, plus Cosmos DB **Total Requests**.

## 8. CI/CD with GitHub Actions

1. Create a GitHub repo, e.g. `stormclaim-cw2`, and push this folder:
   ```bash
   git init
   git add .
   git commit -m "StormClaim CW2"
   git branch -M main
   git remote add origin https://github.com/<you>/stormclaim-cw2.git
   git push -u origin main
   ```
2. Go to **Settings → Secrets and variables → Actions → New repository secret** and add:

   | Secret | Value |
   |---|---|
   | `AZURE_STORAGE_CONNECTION_STRING` | storage account connection string (step 2.4) |
   | `IUPS_URL` `RAI_URL` `RIPS_URL` `UIPS_URL` `DIPS_URL` | the five trigger URLs |
   | `APPINSIGHTS_CONNECTION_STRING` | from step 6 |

3. Open **Actions → Deploy StormClaim front end → Run workflow**, or simply push a change. The pipeline:
   1. checks the JavaScript
   2. builds `config.js` from the secrets
   3. uploads the site to `$web`
4. Open the static website endpoint from step 2.3.

The Logic App URLs contain a secret `sig` key. That is why they live in GitHub Secrets and **never** in the code; `config.js` is in `.gitignore`. Point this out in the video: it is part of the security mark.

**Good CI/CD demo for the video:** change some text in `index.html`, then commit and push. Show the green Actions run and refresh the live site to show the change.

## 9. Final checklist before recording

- [ ] Upload a photo **and** a PDF from the live site. They appear in the list with a thumbnail.
- [ ] Edit a caption and status, and the badge changes.
- [ ] Delete an item. Check that it has gone from the `evidence` container **and** from Data Explorer.
- [ ] Postman: all tests green.
- [ ] GitHub Actions: green run after a push.
- [ ] App Insights: `customEvents` shows your actions.
- [ ] Alert rule and diagnostic settings exist.

## 10. Five-minute video plan (camera on, no CW1 slides)

| Time | Show |
|---|---|
| 0:00–0:20 | Intro: name, StormClaim in one sentence (storm-damage evidence for insurers) |
| 0:20–1:40 | **Live site:** upload a photo and a PDF; the list refreshes. Edit the caption and status, then delete an item. Open DevTools → Network so the calls to the Logic Apps are visible. |
| 1:40–2:40 | **Azure portal:** resource group; `evidence` container with the new blob; Cosmos Data Explorer showing the document (point to `claimId` partition key); IUPS designer, with the run history of the upload you just did. |
| 2:40–3:10 | **REST URIs:** the five trigger URLs and their relative paths. Quick Postman run with green tests. |
| 3:10–3:50 | **CI/CD:** push a small change, show the Actions run and the live site updating; secrets kept in GitHub Secrets. |
| 3:50–4:40 | **Advanced:** App Insights `customEvents` and dependencies, the Azure Monitor alert rule, and the private container plus 30-minute SAS links. |
| 4:40–5:00 | Wrap-up: what worked, one limitation, and what you would add next (e.g. Azure Function for file validation). |

Keep it under 5:00. Going 30 seconds over already costs marks.
