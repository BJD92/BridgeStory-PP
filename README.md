# StoryBridge

StoryBridge is an adventure-story website with separate parent and child pages. Responsive layouts adapt to laptop, tablet, and phone viewports instead of scaling a fixed-size canvas. Scrollbar indicators are hidden, while scrolling remains available when content is taller than the screen. The parent studio requires Supabase Auth; a child joins through a private, unguessable story link. Child pages never show a link to the parent studio. Database row-level security protects parent sessions, and child RPC functions only expose the story fields required by the session.

The Parent Studio uses OpenAI to generate a chapter-by-chapter adventure that adapts to each choice. The parent chooses a fixed chapter count when creating an adventure; each chapter receives three active minutes, and the total duration is not capped at 30 minutes. The parent enters one player name for a solo story or a name for every child in a group, and chooses a boy/girl illustration style for each player. Names identify each child's private link and the AI uses all player names as co-heroes throughout the story. Group narration remains collective and inclusive, while illustrations follow each player's selected appearance. AI requests run in a Supabase Edge Function; the OpenAI API key is never sent to the browser.

## Set up Supabase

1. Create a Supabase project and enable Email authentication.
2. Install [`supabase/schema.sql`](supabase/schema.sql) on a new project. For an existing project, apply the current [`supabase/ai.sql`](supabase/ai.sql) in the SQL Editor to add AI story storage, configurable chapter counts and three-minute pacing, hero illustration selection, parent choice override, parent end-session support, private participant links with randomized turns, and group readiness tracking. It also disables the older direct-choice RPC. Existing 30-minute adventures are migrated to ten three-minute chapters so their timer duration is preserved, and existing sessions receive a Child 1 participant link. Reapply it after schema updates; its changes are safe to run again.
3. `js/config.js` contains the project's URL and public publishable key. The key is intended for browser use; never put a `service_role` or secret key in this website.
4. Public sign-ups are disabled for the connected project. In Supabase Authentication, add/invite the parent's account from the project dashboard. The app intentionally has no public account-creation form, so a child cannot create their own parent login.
5. Serve this folder from a static web host or local HTTP server. The Supabase client requires `http://` or `https://`; opening the HTML files directly with `file://` will not work. Add the deployed site URL to Supabase Auth's allowed redirect URLs.
6. Open `/parent.html` and sign in with the adult account. Choose one child or multiple children when creating an adventure, then enter the player name(s) and illustration choices and confirm the roster. For multiple children, the studio creates a separate private link labeled with each name; all links open the same story, and turns are randomized without repeats until everyone has chosen once. Share each link only with its intended child. Groups are limited to 20 children. Player names, illustration choices, and story details are sent to OpenAI for generation. Anyone with a link can open that child's place in the adventure, so keep the links private.

`index.html` is the welcome page, `parent.html` is the authenticated adult studio, and `story.html?token=...` is the child-only session page. The child URL is a bearer link: anyone who has it can access that one adventure, but cannot access parent accounts or other sessions.

## Session pacing

Each story moment has a collaborative activity, and its next choice unlocks after three minutes of active timer time. In group adventures, each child first marks themselves ready from their private link; the Parent Studio shows who is connected and ready, and the parent starts the shared timer when everyone is ready. The parent can explicitly start early if needed. A child cannot start the shared timer before the parent does. Only the child whose turn is active can submit a choice; everyone sees the same story and turn status. Each child gets one turn before the order is randomized again. Pausing stops the timer. The server measures elapsed time and enforces the gate; the browser also disables choices until they unlock. A one-time parent override can unlock the current choice early; after it is selected, the timer aligns to that moment's three-minute boundary so the next choice unlocks after another three active minutes. Choosing **New session** ends the current adventure on the child's page. The final moment remains available until that adventure's timer expires.

## Set up AI generation

1. Create an OpenAI API key in your OpenAI account and make sure API billing is enabled. Story concepts, player names, illustration choices, scenes, activities, choices, and illustration prompts are sent to OpenAI; avoid entering sensitive information. Creating or updating an adventure generates its first chapter illustration; each later choice generates one chapter and illustration. Image generation adds usage charges, so check current image-model pricing, monitor usage, and configure any available spending limits.
2. In the Supabase Dashboard, open **Edge Functions → Secrets** and add `OPENAI_API_KEY`. Optionally add `OPENAI_MODEL` (defaults to `gpt-4o-mini`) and `OPENAI_IMAGE_MODEL` (defaults to `gpt-image-2.5-flare`). Never put these values in `js/config.js`, the website, or a chat message.
3. Before deploying the Edge Function, apply the current [`supabase/ai.sql`](supabase/ai.sql) in the SQL Editor. Reapply it if you ran an earlier version; it safely updates the functions, adds multiplayer participant/turn support, and creates the public-read `story-art` Storage bucket. Image URLs use unguessable paths and the bucket does not allow public listing. GPT Image access may require OpenAI organization verification.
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

   [`supabase/config.toml`](supabase/config.toml) disables the platform JWT check because the child uses a private link instead of an account. The function verifies parent sign-in itself for story creation and validates the private child link for chapter updates. Supabase supplies its service-role key to the function; it is not exposed to the site.
5. The parent’s **Create Linked Adventure** and **Update Story** actions generate the first chapter and its illustration. When the child whose turn it is, or the parent preview when it is Child 1's turn, chooses an option, the function creates the next chapter from the story so far and selected choice, with a matching illustration. Replaced chapter images are removed from Storage. If illustration generation fails, check the Edge Function logs for the OpenAI error code, parameter, and request ID; prompts and story content are not logged.
   Existing adventures need **Update Story** once to regenerate the opening chapter for the chapter-by-chapter format.

The local website can call the deployed Supabase Edge Function, so you can keep testing the site locally. The current local server is bound to `127.0.0.1`; an iPad cannot reach it until the site is served from a network-accessible address or hosted.

## Run locally

Use the VS Code Live Server extension or another static HTTP server, then open its `/parent.html` address after configuring Supabase. Do not open the files directly with `file://`, and do not expose a server-side service key in the browser.
