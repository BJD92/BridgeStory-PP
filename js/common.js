(function () {
  "use strict";

  var chapterNames = ["The First Clue", "A Curious Companion", "The Hidden Path", "A Tricky Choice", "The Big Discovery", "A Happy Ending"];
  var scenes = [
    { emoji: "🐉", place: "Moonlit clearing", title: "The Moonlit Forest" },
    { emoji: "🦊", place: "The whispering brook", title: "A Friend in the Ferns" },
    { emoji: "🌲", place: "The winding woodland", title: "A Path Appears" },
    { emoji: "🦉", place: "The old owl's lookout", title: "A Clever Little Puzzle" },
    { emoji: "💎", place: "The secret grove", title: "The Thing They Were Seeking" },
    { emoji: "🌈", place: "The forest festival", title: "And the Forest Glowed" }
  ];
  var adultScenes = [
    { emoji: "🗺️", place: "The sealed invitation", title: "An Unsettled Beginning" },
    { emoji: "🌫️", place: "The border crossing", title: "A Necessary Alliance" },
    { emoji: "🕯️", place: "The archive below", title: "Evidence and Motive" },
    { emoji: "⚖️", place: "The council chamber", title: "A Difficult Choice" },
    { emoji: "🔑", place: "The hidden passage", title: "The Cost of Truth" },
    { emoji: "🌅", place: "After the reckoning", title: "What Comes Next" }
  ];
  var toneLines = {
    wonder: ["Magic shimmered softly in the air.", "A sprinkle of stardust danced around them.", "The forest hummed a curious, happy tune."],
    mystery: ["Something nearby made a tiny, curious rustle.", "A trail of clues seemed to lead deeper in.", "The quiet forest held one more secret."],
    funny: ["A nearby mushroom wore a very serious hat.", "Somewhere, a squirrel sneezed three times in a row.", "A frog in a leaf crown gave a tiny royal wave."],
    brave: ["A warm, brave feeling grew inside.", "Every small step made the path feel friendlier.", "Together, they were ready for anything."]
  };
  var choices = [
    ["Follow the tiny sparkling footprints", "Ask Pip the dragon what happened"],
    ["Hop carefully across the stepping stones", "Ask the fox to show a safer crossing"],
    ["Take the glowing bluebell path", "Follow the cinnamon-scented trail"],
    ["A clock!", "Ask the owl for another clue"],
    ["Offer the hedgehog a crunchy apple", "Sing a soft, sleepy lullaby"],
    ["Have a moonlit picnic together", "Make a thank-you lantern for the forest"]
  ];
  var adultChoices = [
    ["Examine the invitation for hidden signs", "Ask the envoy who sent it"],
    ["Offer a temporary alliance", "Hear each side separately first"],
    ["Confront the witness with the record", "Verify the dates with another source"],
    ["Protect the vulnerable group first", "Secure the evidence before acting"],
    ["Publish the full account", "Give those involved a chance to respond"],
    ["Rebuild trust through a shared plan", "Leave room for each side to choose its next step"]
  ];
  var chapterActivities = [
    "What do you think Harlow might notice in the moonlit clearing, and why might it be a clue?",
    "How could Harlow and the others help one another cross the brook safely?",
    "What might the clues on the forest paths tell Harlow about where they lead?",
    "What clues could help Harlow work out the owl's riddle?",
    "How might Harlow return the moonstone while being kind to the sleepy hedgehog?",
    "What do you think Harlow learned on the adventure, and what was your favourite moment?"
  ];
  var defaultConcept = "A tiny dragon has lost the moonstone that lights up the forest.";
  var secondsPerChapter = 180;

  function chapterCount(story) {
    var count = Number(story && story.chapter_count);
    return Number.isSafeInteger(count) && count > 0 ? count : 6;
  }

  function chapterName(story, index) {
    if (index === chapterCount(story) - 1) return story && story.audience === "adult" ? "The Conclusion" : "The Happy Ending";
    return index < chapterNames.length - 1 ? chapterNames[index] : ("Story Moment " + (index + 1));
  }

  function sceneForChapter(story, index) {
    if (story && story.audience === "adult") {
      if (index === chapterCount(story) - 1) return adultScenes[adultScenes.length - 1];
      return adultScenes[index % (adultScenes.length - 1)];
    }
    if (index === chapterCount(story) - 1) return scenes[scenes.length - 1];
    return scenes[index % (scenes.length - 1)];
  }

  function getClient() {
    var config = window.STORYBRIDGE_CONFIG || {};
    if (!window.supabase || !config.supabaseUrl || config.supabaseUrl.indexOf("YOUR-PROJECT") !== -1 ||
        !config.supabaseAnonKey || config.supabaseAnonKey.indexOf("YOUR_") === 0) {
      throw new Error("Connect a Supabase project first. Follow the setup steps in README.md.");
    }
    return window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  }

  async function edgeErrorMessage(error) {
    var message = error && error.message ? error.message : "The AI request failed.";
    if (error && error.context && typeof error.context.clone === "function") {
      try {
        var details = await error.context.clone().json();
        if (details && typeof details.error === "string") message = details.error;
      } catch (parseError) {
        return message;
      }
    }
    return message;
  }

  function formatTime(seconds) {
    var minutes = Math.floor(seconds / 60);
    return String(minutes).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
  }

  function secondsUntilNextChoice(story) {
    if (!story) return secondsPerChapter;
    if (story.choice_override) return 0;
    var count = chapterCount(story);
    var chapter = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    if (chapter >= count - 1) return 0;
    var totalSeconds = count * secondsPerChapter;
    var remaining = Number(story.remaining_seconds);
    if (!Number.isFinite(remaining)) remaining = totalSeconds;
    var elapsed = totalSeconds - Math.max(0, Math.min(totalSeconds, remaining));
    return Math.max(0, (chapter + 1) * secondsPerChapter - elapsed);
  }

  function activeTurnSlot(story) {
    if (!story || !Array.isArray(story.turn_order) || !story.turn_order.length) return 0;
    var position = Number(story.turn_position);
    if (!Number.isSafeInteger(position) || position < 0 || position >= story.turn_order.length) return 0;
    return Number(story.turn_order[position]);
  }

  function canChooseAtCurrentTime(story) {
    return Boolean(story && story.started && !story.ended && !story.image_safety_paused &&
      Number(story.chapter) < chapterCount(story) - 1 &&
      !hasPendingChallenge(story) &&
      secondsUntilNextChoice(story) === 0);
  }

  function hasPendingChallenge(story) {
    return Boolean(story && story.challenge != null && !story.challenge_solved);
  }

  function canChoose(story) {
    return canChooseAtCurrentTime(story) && story.is_my_turn !== false;
  }

  function canChooseForSlot(story, slot) {
    return canChooseAtCurrentTime(story) && activeTurnSlot(story) === slot;
  }

  function choiceGateMessage(story) {
    if (!story || story.ended) return "";
    var count = chapterCount(story);
    var chapter = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    if (chapter === count - 1) return "Enjoy this final story moment. Players can finish when they are ready.";
    if (story.is_my_turn === false) {
      return "It's " + (story.active_turn_label || ("Player " + (activeTurnSlot(story) + 1))) +
        "'s turn to choose. Enjoy the story together!";
    }
    if (!story.started) return "Start the timer to begin this three-minute story moment.";
    if (hasPendingChallenge(story)) return "Solve the chapter challenge before choosing what happens next.";
    if (story.choice_override) return "Your Game Master unlocked this choice. Choose how the adventure continues.";
    var remaining = secondsUntilNextChoice(story);
    if (remaining > 0) {
      if (story.paused) return "The timer is paused. Resume it to continue this moment; your next choice unlocks in " + formatTime(remaining) + ".";
      return "Take your time with this activity. Your next choice unlocks in " + formatTime(remaining) + ".";
    }
    return "Ready for the next choice? Choose how the adventure continues.";
  }

  function generatedChapter(story, index) {
    var generated = story && story.generated_story;
    if (!generated || !Array.isArray(generated.chapters)) return null;
    var chapter = generated.chapters[index];
    return chapter && typeof chapter === "object" ? chapter : null;
  }

  function chapterImage(story, index) {
    var chapter = generatedChapter(story, index);
    if (!chapter || typeof chapter.image_path !== "string") return "";
    var pathPattern = /^[0-9a-f]{64}\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/){2}chapter-(\d+)\.jpg$/i;
    var match = pathPattern.exec(chapter.image_path);
    var config = window.STORYBRIDGE_CONFIG || {};
    if (!match || Number(match[2]) !== index + 1 || typeof config.supabaseUrl !== "string") return "";
    var encodedPath = chapter.image_path.split("/").map(encodeURIComponent).join("/");
    return config.supabaseUrl.replace(/\/$/, "") + "/storage/v1/object/public/story-art/" + encodedPath;
  }

  function showChapterImage(image, story, index) {
    var container = image.parentElement;
    var imageUrl = chapterImage(story, index);
    if (!imageUrl) {
      image.onerror = null;
      image.removeAttribute("src");
      image.dataset.imageUrl = "";
      image.dataset.imageFailed = "";
      image.classList.add("hidden");
      container.classList.remove("has-generated-image");
      return;
    }
    if (image.dataset.imageUrl === imageUrl && image.dataset.imageFailed === "true") return;
    image.onerror = function () {
      image.onerror = null;
      image.dataset.imageFailed = "true";
      image.classList.add("hidden");
      container.classList.remove("has-generated-image");
      toast("This story illustration couldn't load. Check your connection.");
    };
    if (image.dataset.imageUrl !== imageUrl) {
      image.dataset.imageUrl = imageUrl;
      image.dataset.imageFailed = "";
      image.src = imageUrl;
    }
    image.classList.remove("hidden");
    container.classList.add("has-generated-image");
  }

  function chapterTitle(story, index) {
    var chapter = generatedChapter(story, index);
    if (!chapter || typeof chapter.title !== "string") return chapterName(story, index);
    return chapter.title.split(/\s+/).map(function (word) {
      return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    }).join(" ");
  }

  function chapterChoices(story) {
    var index = Math.max(0, Math.min(chapterCount(story) - 1, Number(story && story.chapter) || 0));
    var chapter = generatedChapter(story, index);
    if (chapter && Array.isArray(chapter.choices) && chapter.choices.length === 2) return chapter.choices;
    if (story && story.audience === "adult") return adultChoices[index % adultChoices.length];
    return choices[index % choices.length];
  }

  function discussionNote(story, index) {
    var notes = story && story.discussion_notes;
    return notes && typeof notes[index] === "string" ? notes[index] : "";
  }

  function chapterActivity(story) {
    var index = Math.max(0, Math.min(chapterCount(story) - 1, Number(story && story.chapter) || 0));
    var generated = generatedChapter(story, index);
    if (generated && typeof generated.activity === "string") return generated.activity;
    if (story && story.audience === "adult") {
      var adultActivities = [
        "What detail in the premise seems most important, and what might it suggest about the people involved?",
        "What does each side gain from this alliance, and what might make it fragile?",
        "Which piece of evidence feels most reliable? What alternative explanation should the group consider?",
        "What values are in tension here, and what consequence would your choice accept?",
        "What truth should be shared, and who might be affected by revealing it?",
        "What should the group carry forward from this outcome?"
      ];
      return adultActivities[index % adultActivities.length];
    }
    var hero = story && story.hero ? story.hero : "the young hero";
    var activityIndex = index === chapterCount(story) - 1 ?
      chapterActivities.length - 1 : index % (chapterActivities.length - 1);
    return chapterActivities[activityIndex].replace(/\bHarlow\b/g, hero);
  }

  function sceneText(story) {
    var adultAudience = story.audience === "adult";
    var hero = story.hero || (adultAudience ? "The protagonist" : "Young hero");
    var concept = story.concept || defaultConcept;
    var tone = toneLines[story.tone] ? story.tone : "wonder";
    var index = Math.max(0, Math.min(chapterCount(story) - 1, Number(story.chapter) || 0));
    var choiceIndex = Number.isInteger(story.last_choice_index) ? story.last_choice_index : null;
    var previousChapter = generatedChapter(story, Math.max(0, index - 1));
    var previousChoices = previousChapter && Array.isArray(previousChapter.choices) ?
      previousChapter.choices : story.audience === "adult" ?
        adultChoices[Math.max(0, index - 1) % adultChoices.length] :
        choices[Math.max(0, index - 1) % choices.length];
    var lead = choiceIndex === null ? "" : hero + " chose to " + previousChoices[choiceIndex].toLowerCase() + ". ";
    var generated = generatedChapter(story, index);
    if (generated && typeof generated.scene === "string") return generated.scene;
    if (adultAudience) {
      var adultParagraphs = [
        hero + " had expected a quiet evening, but " + concept + " had changed the balance of things. A sealed invitation lay beside the fire, marked with a crest no one in the room recognized. The others offered explanations; none quite fit. Rather than settle on the first answer, " + hero + " studied the seal and asked who stood to benefit from the timing. A knock sounded at the door.",
        lead + "The road ahead was open, though the people waiting at its end had reasons to distrust one another. " + hero + " listened for what each left unsaid and weighed the cost of bringing them together. A practical compromise might buy time; a direct challenge could expose the truth sooner. The decision would shape more than the next few hours.",
        lead + "In the archive, a record contradicted the account everyone had accepted. Its author had vanished, while the person named in its pages was still close enough to answer questions. " + hero + " compared dates, signatures, and motive, looking for the smallest detail that could distinguish an honest mistake from a deliberate lie.",
        lead + "The council offered two workable plans, each protecting something important and putting something else at risk. " + hero + " asked who would bear the consequences if the plan failed. For a moment, the room fell quiet. No option was clean, but the group could still choose openly and decide what safeguards to put in place.",
        lead + "Behind the hidden passage, the missing account finally made sense. It explained the crisis but did not excuse every choice that had led there. " + hero + " could reveal the full record now, or give the people involved a chance to respond first. Either way, trust would have to be rebuilt through actions.",
        lead + "By morning, the immediate crisis had passed, though its consequences were only beginning. The group compared what had changed, who still needed support, and which promises should be kept. " + hero + " looked toward the road ahead with a clearer sense of what the others valued—and of what they were prepared to stand for."
      ];
      return adultParagraphs[index % adultParagraphs.length];
    }
    var paragraphs = [
      hero + " was ready for an adventure: " + concept + " In the moonlit woods, a little dragon named Pip fluttered between the ferns. Pip's moonstone was missing, and without it the forest's lantern flowers would soon go dark. " + hero + " paused to listen: leaves whispered overhead, a brook tinkled nearby, and tiny silver footprints curved around a tree. Pip looked hopeful as " + hero + " studied the clues. " + toneLines[tone][0] + " What should " + hero + " do first?",
      lead + "A fox with a bright blue scarf appeared beside the brook. It had seen a silver sparkle bobbing downstream, but the stepping stones were slippery and the water swirled around them. The fox offered to help. Pip tested the nearest stone with one careful paw while " + hero + " looked for a safe route. On the far bank, a faint trail of glitter disappeared between the trees. " + toneLines[tone][1] + " How will they cross?",
      lead + "On the other side, three paths curled beneath the trees: one covered in soft moss, one lined with glowing bluebells, and one that smelled wonderfully of cinnamon. Each path held a different clue: a feather, a tiny bell, or a sparkling pawprint. Pip's wings gave an excited flap, while the fox sniffed the breeze. " + toneLines[tone][2] + " Which path feels right?",
      lead + "The path led to an old owl perched beside a wooden gate. A small riddle was carved into it: “I have a face and two hands, but no arms or feet. What am I?” A little clock above the gate ticked softly, and the owl watched with a kind, curious look. " + hero + " noticed the riddle's words matched the shape of something hidden nearby. " + toneLines[tone][0] + " What will " + hero + " answer?",
      lead + "Beyond the gate, the moonstone sparkled inside a nest of soft leaves. But a sleepy hedgehog was curled right beside it! Pip whispered that they should be gentle. The fox spotted a trail of leaves leading around the nest, and " + hero + " saw that the moonstone's glow was making the hedgehog's den warm and cozy. " + toneLines[tone][1] + " How can they get the stone safely?",
      lead + "With the moonstone back where it belonged, golden light spread through every branch. The dragon, fox, owl and hedgehog gathered beneath the tallest tree, where the lantern flowers glowed like a new constellation. They celebrated with " + (tone === "funny" ? "a very wobbly dance-off." : "a tiny forest picnic.") + " Pip thanked " + hero + " for listening, noticing clues, and helping everyone work together. " + toneLines[tone][2] + " " + hero + " had made the forest shine again."
    ];
    return paragraphs[index] || hero + " continued the adventure. " + toneLines[tone][index % toneLines[tone].length];
  }

  function makeToken() {
    var bytes = new Uint8Array(32);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
  }

  function makeUuid() {
    var bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    var hex = Array.from(bytes, function (byte) {
      return byte.toString(16).padStart(2, "0");
    }).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" +
      hex.slice(16, 20) + "-" + hex.slice(20);
  }

  function hashToken(token) {
    return window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)).then(function (digest) {
      return Array.from(new Uint8Array(digest), function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
    });
  }

  function makeJoinCode() {
    var alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    return Array.from(window.crypto.getRandomValues(new Uint8Array(10)), function (byte) {
      return alphabet[byte & 31];
    }).join("");
  }

  function normalizeJoinCode(code) {
    return code.toUpperCase().replace(/[\s-]/g, "");
  }

  function bytesToHex(bytes) {
    return Array.from(bytes, function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
  }

  function hexToBytes(hex) {
    return new Uint8Array(hex.match(/../g).map(function (pair) { return parseInt(pair, 16); }));
  }

  async function joinCodeKey(code) {
    var material = new TextEncoder().encode("StoryBridge join code v1:" + code);
    var hash = await window.crypto.subtle.digest("SHA-256", material);
    return window.crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  async function encryptJoinToken(code, token) {
    var iv = window.crypto.getRandomValues(new Uint8Array(12));
    var encrypted = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv }, await joinCodeKey(code), new TextEncoder().encode(token));
    return { encryptedToken: bytesToHex(new Uint8Array(encrypted)), iv: bytesToHex(iv) };
  }

  async function decryptJoinToken(code, encryptedToken, iv) {
    if (!/^[a-f0-9]{160}$/.test(encryptedToken) || !/^[a-f0-9]{24}$/.test(iv)) {
      throw new Error("Invalid join response");
    }
    var decrypted = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: hexToBytes(iv) }, await joinCodeKey(code), hexToBytes(encryptedToken));
    var token = new TextDecoder().decode(decrypted);
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid player token");
    return token;
  }

  function toast(message) {
    var element = document.getElementById("toast");
    if (!element) return;
    element.textContent = message;
    element.classList.add("show");
    window.clearTimeout(element._timer);
    element._timer = window.setTimeout(function () { element.classList.remove("show"); }, 2600);
  }

  window.StoryBridge = {
    chapterNames: chapterNames,
    chapterCount: chapterCount,
    chapterName: chapterName,
    sceneForChapter: sceneForChapter,
    chapterActivities: chapterActivities,
    chapterActivity: chapterActivity,
    chapterChoices: chapterChoices,
    chapterTitle: chapterTitle,
    choices: choices,
    defaultConcept: defaultConcept,
    discussionNote: discussionNote,
    canChoose: canChoose,
    canChooseForSlot: canChooseForSlot,
    hasPendingChallenge: hasPendingChallenge,
    activeTurnSlot: activeTurnSlot,
    chapterImage: chapterImage,
    choiceGateMessage: choiceGateMessage,
    formatTime: formatTime,
    getClient: getClient,
    edgeErrorMessage: edgeErrorMessage,
    decryptJoinToken: decryptJoinToken,
    encryptJoinToken: encryptJoinToken,
    hashToken: hashToken,
    makeJoinCode: makeJoinCode,
    makeUuid: makeUuid,
    makeToken: makeToken,
    normalizeJoinCode: normalizeJoinCode,
    secondsUntilNextChoice: secondsUntilNextChoice,
    sceneText: sceneText,
    scenes: scenes,
    showChapterImage: showChapterImage,
    toast: toast
  };
}());
