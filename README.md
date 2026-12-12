# StoryBridge Studio

**Where Stories Connect.** StoryBridge Studio is a collaborative adventure website with a private Game Master portal and separate Player pages. Responsive layouts adapt to laptop, tablet, and phone viewports. The Game Master Studio requires Supabase Auth; players join through individual private codes or links and cannot access the studio without an account. Database row-level security protects sessions, and private-link RPC functions only expose the story fields required by each session.

The player page places the full illustration above the story. Challenge answers sit side by side where space allows and stack on narrow phones. Longer illustrations and stories remain accessible by scrolling.

The Game Master Studio uses OpenAI to generate and adapt an adventure chapter by chapter. The Game Master chooses the story audience (Children or Adults), enters one player name or a group roster, and selects an illustration appearance for each player. Choose Children whenever children are playing; Adults mode uses more nuanced themes and choices while staying non-explicit and non-graphic. Each chapter receives three active minutes, and the Game Master can choose any supported chapter count. Player names identify private links and appear as co-heroes in the shared story. AI requests run in a Supabase Edge Function; the OpenAI API key is never sent to the browser.

The initial Game Master preview uses the bundled `example-story.jpg` illustration. It does not generate a new image or incur an AI request at login; created adventures use their own generated illustrations.

## Set up Supabase

1. Create a Supabase project and enable Email authentication.
2. Install [`supabase/schema.sql`](supabase/schema.sql) on a new project. For an existing project, apply the current [`supabase/ai.sql`](supabase/ai.sql) in the SQL Editor. Then apply [`supabase/join-codes.sql`](supabase/join-codes.sql) and [`supabase/finish-adventure.sql`](supabase/finish-adventure.sql) on either project. These scripts add AI story storage, pacing and challenges, private participant access, join codes and group readiness tracking. They can be reapplied.
3. `js/config.js` contains the project's URL and public publishable key. The key is intended for browser use; never put a `service_role` or secret key in this website.
4. Public sign-ups are disabled for the connected project. In Supabase Authentication, add/invite the Game Master's account from the project dashboard. The app intentionally has no public account-creation form.
5. Serve this folder from a static web host using HTTPS, or from `localhost` for local testing. Secure browser cryptography is required; opening the HTML files directly with `file://` or using ordinary HTTP on another device is not supported. Add the deployed site URL to Supabase Auth's allowed redirect URLs.
6. Open `/parent.html` and sign in as the Game Master. Choose one player or a group, enter each name and illustration appearance, confirm the roster, and select the audience. Choose Children if the group includes any children. For groups, each player gets a separate private code and link to the same adventure and a randomized turn. Groups are limited to 20 players. Player names, illustration choices, story audience, and story details are sent to OpenAI; avoid sensitive information and keep codes and links private.

`index.html` is the welcome page, `parent.html` is the authenticated Game Master Studio, and `story.html` is the Player page. Each player receives their own code when the adventure is created. Send the code privately; the player opens **Join with a player code** on the website and enters it. Codes expire after 30 minutes and can be used once. **New code** replaces the previous code for that player without changing their existing link. If a code expires, is used, or a connection fails after redemption, ask the Game Master for a new one. The Player page offers **Continue last adventure** on the same browser after joining; clearing browser storage removes this option.

Existing `story.html?token=...` player links remain available in the Studio under **Or share a private link**. Whether joining by code or link, each player permits one active browser profile at a time; tabs in the same profile share a connection. After two minutes without a connection heartbeat (for example, when the page is closed or backgrounded), another device can connect. The Game Master can also release a player's connection from Player check-in. The disconnected player can use **Try connecting again** after a connection becomes available. Browser storage must be enabled for reconnecting.

Codes and player URLs are bearer credentials: anyone who has one can claim an available connection. The lock does not verify a person's identity or prevent copying browser data, so keep both private. Join codes are stored as hashes; the player token is encrypted using the code before it is sent to Supabase. Redemption is limited to 60 attempts per minute across the project, so heavy use or abuse may temporarily delay everyone joining. The lock does not revoke images already downloaded or shared separately.

## Session pacing

In the final chapter, each player can choose **Finish adventure**. A solo adventure ends immediately; a group waits until every player has confirmed, then ends and returns everyone to the code page. If the timer reaches zero during the final chapter, it stops while players finish. If it runs out before the final chapter, the adventure ends as before and players can return to the code page. The Game Master can end an adventure early with **New session** if someone cannot finish. Updating the story resets finish confirmations.

Each story moment has an age-appropriate, open-ended question about the scene for players to discuss, and its next choice unlocks after three minutes of active timer time. The final chapter is generated as a conclusion that resolves the adventure and reflects the players' choices; its question looks back on the story rather than opening another decision. In group adventures, players mark themselves ready from their private links; the Game Master sees connection/readiness and starts the shared timer once everyone is ready, or may start early. Only the player whose turn is active can submit a choice; everyone sees the same story and turn status. Each player gets one turn before the order is randomized again. Pausing stops the timer. A one-time Game Master override can unlock the current choice early; after it is selected, the timer aligns to that moment's three-minute boundary. Choosing **New session** ends the current adventure on every player's page.

The Game Master can optionally enter discussion notes in the Player View for the current chapter. Notes save automatically and are visible to every player with a private adventure link. Wait for save confirmation before a player chooses: saved notes from the current and earlier chapters are sent to OpenAI as context for the next chapter. Notes saved after generation starts can only influence later chapters; final-chapter notes cannot change an ending already generated. Avoid sensitive information. **Update Story** restarts the story and clears its notes.

The Game Master can choose how many chapters have challenges, from zero to one fewer than the number of chapters, and select built-in, AI-generated, or mixed puzzles. Mixed mode selects a source randomly for each challenge, so a short adventure may not contain both. Challenges are placed randomly as the adventure progresses; the ending has no challenge. The current player's multiple-choice challenge must be solved before the story choice becomes available. Incorrect answers can be retried. The shared timer automatically stops while a challenge is being created or remains unsolved, and resumes when it is solved or skipped unless someone manually paused the adventure. The normal three active minutes still apply; the Game Master's early unlock skips the timer wait, not the challenge. Challenge time extends the adventure beyond its estimated duration. Updating the story resets progress and randomly places new challenges. Existing adventures retain built-in puzzles by default.

Built-in challenges use preset riddles, number patterns, and equations. AI challenges are generated from the current story concept and scene for the selected audience; those details are sent to OpenAI and AI usage charges apply. AI can produce unclear or incorrect puzzles, so the Game Master can use **Generate AI replacement** or **Skip challenge** in the Player View. Failed generation is shown explicitly and can be retried using a replacement or skipped. The Game Master Studio or the active player's page can start generation; a server-side lease prevents simultaneous requests from generating multiple puzzles. Answers are stored and checked on the server and are not included in the player page.

Keep the Game Master Studio open during play: refreshing it currently loses the studio's in-memory active session, player links and ability to create replacement codes, including access to the challenge recovery controls.

## Set up AI generation

1. Create an OpenAI API key in your OpenAI account and make sure API billing is enabled. Story audience, concepts, player names, illustration choices, discussion notes, scenes, activities, choices, and illustration prompts are sent to OpenAI; avoid entering sensitive information. Children mode is age-appropriate; Adults mode supports richer narrative complexity without explicit or graphic content. Creating or updating an adventure generates its first chapter illustration; each later choice generates one chapter and illustration. Image generation adds usage charges, so check current image-model pricing, monitor usage, and configure any available spending limits.
2. In the Supabase Dashboard, open **Edge Functions → Secrets** and add `OPENAI_API_KEY`. Optionally add `OPENAI_MODEL` (defaults to `gpt-4o-mini`) and `OPENAI_IMAGE_MODEL` (defaults to `gpt-image-2.5-flare`). Never put these values in `js/config.js`, the website, or a chat message.
3. Before deploying the Edge Function, apply the current [`supabase/ai.sql`](supabase/ai.sql) in the SQL Editor. Reapply it if you ran an earlier version; it safely updates the functions, adds the audience field, multiplayer support and player connection locks, and creates the public-read `story-art` Storage bucket. Publish the current website and deploy the current Edge Function at the same time: older pages and Edge Functions do not support challenge generation and timer holds. Image URLs use unguessable paths and the bucket does not allow public listing. GPT Image access may require OpenAI organization verification.
4. Install the Supabase CLI. On Windows, first install [Scoop](https://scoop.sh) if needed, then run:

   ```powershell
   scoop bucket add supabase https://github.com/supabase/scoop-bucket.git
   scoop install supabase
   ```

   Then open a terminal in this project folder and connect/deploy:

   ```powershell
   supabase login
   supabase link --project-ref <your-project-ref>
   supabase functions deploy story-ai
   ```

   [`supabase/config.toml`](supabase/config.toml) disables the platform JWT check because players use private links instead of accounts. The function verifies Game Master sign-in for story creation and accepts either the owning Game Master or the active player's authenticated private connection for challenge generation. Chapter updates likewise require the owning Game Master or a valid player connection. Supabase supplies its service-role key to the function; it is not exposed to the site.
5. The Game Master's **Create Linked Adventure** and **Update Story** actions generate the first chapter and its illustration. When the player whose turn it is, or the Game Master preview, chooses an option, the function creates the next chapter from the story so far and selected choice, with a matching audience-specific illustration. Replaced chapter images are removed from Storage. If illustration generation fails, check the Edge Function logs for the OpenAI error code, parameter, and request ID; prompts and story content are not logged.
   Existing adventures need **Update Story** once to regenerate the opening chapter for the chapter-by-chapter format.

The local website can call the deployed Supabase Edge Function, so you can keep testing the site locally. The current local server is bound to `127.0.0.1`; an iPad cannot reach it until the site is served from a network-accessible address or hosted.

## Run locally

Use the VS Code Live Server extension or another static HTTP server, then open its `/parent.html` address after configuring Supabase. Do not open the files directly with `file://`, and do not expose a server-side service key in the browser.

Run the focused tests with Node.js: `node --test tests\challenge-gating.test.cjs tests\join-code.test.cjs`.
