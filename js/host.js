(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var client = null;
  var user = null;
  var authMode = "sign-in";
  var authBusy = false;
  var currentSession = null;
  var childToken = "";
  var childParticipants = [];
  var participantStatuses = [];
  var readinessError = "";
  var pollTimer = null;
  var localTimer = null;
  var lastTimerSync = 0;
  var choiceBusy = false;
  var endingSession = false;
  var timerAtZeroSync = false;
  var imageResumeBusy = false;
  var maximumChapterCount = Math.floor(Number.MAX_SAFE_INTEGER / 180);
  var maximumParticipants = 20;
  var participantValues = [{ name: "", gender: "girl" }];
  var playersConfirmed = false;
  var discussionDrafts = new Map();
  var discussionSaveTimer = null;
  var discussionSavePromise = null;
  var discussionSaveError = "";
  var discussionSaveNotice = "";
  var discussionWriteVersion = 0;
  var updatingStory = false;
  var signingOut = false;
  var challengeControlBusy = false;
  var challengeWriteVersion = 0;
  var challengeAttempts = new Map();
  var challengeGenerationError = "";
  var challengeGenerationErrorId = "";
  var twistChapter = null;
  var twistCandidate = "";
  var twistApplied = "";
  var twistBusy = false;
  var twistStatus = "";
  var characterBusy = false;
  var characterStatus = "";
  var characterGenerationFailed = false;
  var characterWriteVersion = 0;

  function charactersReady() {
    return Boolean(currentSession && !readinessError &&
      participantStatuses.length === Number(currentSession.participant_count) &&
      participantStatuses.every(function (player) {
        return player.character_name && player.character_strength && player.character_item;
      }));
  }

  function renderCharacterReview() {
    var pending = Boolean(currentSession && currentSession.character_setup && !currentSession.generated_story &&
      !currentSession.ended);
    var available = Boolean(currentSession && currentSession.character_setup && !currentSession.ended);
    $("character-review").classList.toggle("hidden", !available);
    if (!available) return;
    var list = $("character-review-list");
    list.replaceChildren();
    participantStatuses.forEach(function (player) {
      var line = document.createElement("p");
      line.textContent = player.label + ": " + (player.character_name ?
        player.character_name + " — " + (player.gender === "girl" ? "Girl / woman" : "Boy / man") +
          "; strength: " + player.character_strength + "; item: " + player.character_item :
        "Waiting for a character");
      list.appendChild(line);
    });
    $("character-host-entry").classList.toggle("hidden", !pending || Boolean(currentSession.characters_locked));
    var select = $("character-player");
    var optionsKey = participantStatuses.map(function (player) { return player.slot + ":" + player.label; }).join("|");
    if (select.dataset.optionsKey !== optionsKey) {
      var selected = select.value;
      select.replaceChildren();
      participantStatuses.forEach(function (player) {
        var option = document.createElement("option");
        option.value = String(player.slot);
        option.textContent = player.label;
        select.appendChild(option);
      });
      if (Array.from(select.options).some(function (option) { return option.value === selected; })) select.value = selected;
      select.dataset.optionsKey = optionsKey;
    }
    $("character-review-status").textContent = characterStatus;
    $("gm-save-character").disabled = characterBusy || Boolean(currentSession.characters_locked);
    $("retry-character-generation").classList.toggle("hidden", !pending || !characterGenerationFailed);
    $("retry-character-generation").disabled = characterBusy || Boolean(currentSession.characters_locked) || !charactersReady();
  }

  function maybeCreateOpening() {
    if (!currentSession || !currentSession.character_setup || currentSession.generated_story ||
        currentSession.started || currentSession.ended || currentSession.characters_locked ||
        endingSession || updatingStory || characterBusy || characterGenerationFailed || !charactersReady()) return;
    createCharacterOpening();
  }

  function retryCharacterGeneration() {
    if (!charactersReady() || characterBusy || !currentSession || currentSession.characters_locked) return;
    characterGenerationFailed = false;
    maybeCreateOpening();
  }

  async function saveGameMasterCharacter() {
    if (!currentSession || characterBusy) return;
    var sessionId = currentSession.id;
    characterBusy = true;
    characterStatus = "Saving character...";
    renderCharacterReview();
    try {
      var result = await client.rpc("parent_save_character", {
        p_session_id: sessionId, p_slot: Number($("character-player").value),
        p_name: $("gm-character-name").value, p_gender: $("gm-character-gender").value,
        p_strength: $("gm-character-strength").value, p_item: $("gm-character-item").value
      });
      if (result.error) throw result.error;
      if (!result.data || result.data.saved !== true) throw new Error("Invalid save confirmation.");
      characterStatus = characterGenerationFailed ? "Character saved. Retry creating the opening when ready." : "Character saved.";
      await refreshParticipantReadiness(sessionId);
    } catch (error) {
      characterStatus = "Couldn't save the character: " + (error.message || "Connection failed.");
    } finally {
      characterBusy = false;
      renderCharacterReview();
      maybeCreateOpening();
    }
  }

  async function createCharacterOpening() {
    if (!currentSession || characterBusy || currentSession.generated_story) return;
    var sessionId = currentSession.id;
    var locked = false;
    var revision = "";
    var generated = null;
    var saveAttempted = false;
    characterBusy = true;
    characterStatus = "Creating the opening story and illustration...";
    renderCharacterReview();
    try {
      var result = await client.rpc("parent_lock_characters", { p_session_id: sessionId });
      if (result.error) throw result.error;
      locked = true;
      characterWriteVersion += 1;
      var participants = result.data && result.data.participants;
      revision = result.data && result.data.revision;
      if (!Array.isArray(participants) || participants.length !== Number(currentSession.participant_count) ||
          typeof revision !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(revision)) {
        throw new Error("Invalid character setup response.");
      }
      var values = {
        hero: participants[0].name, hero_gender: participants[0].gender, participants: participants,
        concept: currentSession.concept, audience: currentSession.audience, tone: currentSession.tone,
        chapter_count: Number(currentSession.chapter_count), personalized_ending: currentSession.personalized_ending
      };
      generated = await generateStory(values, sessionId);
      var openingStory = Object.assign({}, generated, { _character_revision: revision });
      saveAttempted = true;
      var saved = await client.from("adventure_sessions").update({ generated_story: openingStory })
        .eq("id", sessionId).select("*").single();
      if (saved.error) throw saved.error;
      if (!saved.data) throw new Error("The server returned no story confirmation.");
      if (!currentSession || currentSession.id !== sessionId) return;
      characterWriteVersion += 1;
      showSession(saved.data);
      characterStatus = "";
      setMessage("studio-message", "The opening story is ready.", true);
    } catch (error) {
      var message = "Couldn't create the opening story: " + (error.message || "Connection failed.");
      if (saveAttempted) {
        try {
          var latest = await client.from("adventure_sessions").select("*").eq("id", sessionId).single();
          if (latest.error || !latest.data) throw latest.error || new Error("No adventure returned.");
          if (latest.data.generated_story) {
            if (currentSession && currentSession.id === sessionId) {
              characterWriteVersion += 1;
              showSession(latest.data);
              characterStatus = "";
              setMessage("studio-message", "The opening story was saved and is ready.", true);
            }
            return;
          }
        } catch (checkError) {
          characterGenerationFailed = true;
          characterStatus = message + " The save could not be checked; check the adventure before retrying. " +
            (checkError.message || "Connection failed.");
          return;
        }
      }
      if (generated) message += " The generated illustration may remain in storage.";
      if (locked && revision) {
        try {
          var unlocked = await client.rpc("parent_unlock_characters", { p_session_id: sessionId, p_revision: revision });
          if (unlocked.error) throw unlocked.error;
        } catch (unlockError) {
          message += " Character setup couldn't be reopened. Check the saved adventure before retrying: " + unlockError.message;
        }
      } else if (locked) message += " Character setup may still be locked; check the saved adventure.";
      characterStatus = message;
      characterGenerationFailed = true;
    } finally {
      characterBusy = false;
      renderCharacterReview();
    }
  }

  function renderStoryTwist() {
    var available = Boolean(currentSession && currentSession.started && !currentSession.ended &&
      Number(currentSession.chapter) < window.StoryBridge.chapterCount(currentSession) - 1);
    var key = currentSession ? currentSession.id + ":" + currentSession.chapter : null;
    if (twistChapter !== key) {
      twistChapter = key;
      twistCandidate = "";
      twistApplied = "";
      twistStatus = "";
    }
    $("story-twist").classList.toggle("hidden", !available);
    $("story-twist-candidate").textContent = twistCandidate ? "Suggestion: " + twistCandidate : "";
    $("story-twist-applied").textContent = twistApplied ? "Approved for the next chapter: " + twistApplied : "";
    $("story-twist-status").textContent = twistStatus;
    $("suggest-twist").disabled = twistBusy || choiceBusy;
    $("apply-twist").classList.toggle("hidden", !twistCandidate);
    $("dismiss-twist").classList.toggle("hidden", !twistCandidate);
    $("apply-twist").disabled = twistBusy || choiceBusy;
    $("dismiss-twist").disabled = twistBusy;
    $("remove-twist").disabled = twistBusy || choiceBusy;
  }

  async function suggestStoryTwist() {
    if (!currentSession || twistBusy || choiceBusy) return;
    var key = currentSession.id + ":" + currentSession.chapter;
    twistBusy = true;
    twistStatus = "Creating a private suggestion...";
    renderStoryTwist();
    try {
      var result = await client.functions.invoke("story-ai", {
        body: { action: "suggest_twist", token: childToken }
      });
      if (result.error) throw new Error(await window.StoryBridge.edgeErrorMessage(result.error));
      if (!currentSession || key !== currentSession.id + ":" + currentSession.chapter) return;
      if (!result.data || Number(result.data.chapter) !== Number(currentSession.chapter) ||
          typeof result.data.suggestion !== "string" || !result.data.suggestion.trim() ||
          result.data.suggestion.length > 500) throw new Error("The AI returned an invalid suggestion.");
      twistCandidate = result.data.suggestion;
      twistStatus = "Only you can see this suggestion. Choose whether to use it.";
    } catch (error) {
      if (currentSession && key === currentSession.id + ":" + currentSession.chapter) {
        twistStatus = "Couldn't suggest a twist: " + (error.message || "Connection failed.");
      }
    } finally {
      twistBusy = false;
      renderStoryTwist();
    }
  }

  async function setStoryTwist(suggestion) {
    if (!currentSession || twistBusy || choiceBusy) return;
    var key = currentSession.id + ":" + currentSession.chapter;
    var sessionId = currentSession.id;
    var chapter = Number(currentSession.chapter);
    twistBusy = true;
    twistStatus = "Saving your choice...";
    renderStoryTwist();
    try {
      var result = await client.rpc("parent_set_story_twist", {
        p_session_id: sessionId, p_chapter: chapter, p_suggestion: suggestion
      });
      if (result.error) throw result.error;
      if (!currentSession || key !== currentSession.id + ":" + currentSession.chapter) return;
      if (!result.data || Number(result.data.chapter) !== chapter ||
          result.data.applied !== Boolean(suggestion) ||
          (suggestion && result.data.suggestion !== suggestion)) {
        throw new Error("The server returned an invalid confirmation.");
      }
      twistApplied = suggestion || "";
      twistCandidate = "";
      twistStatus = suggestion ? "Approved for the next chapter." : "The approved twist was removed.";
    } catch (error) {
      if (currentSession && key === currentSession.id + ":" + currentSession.chapter) {
        twistStatus = "Couldn't confirm the twist: " + (error.message || "Connection failed.") +
          " Use Clear approved twist to ensure none is queued.";
      }
    } finally {
      twistBusy = false;
      renderStoryTwist();
    }
  }

  function discussionKey(sessionId, chapter) {
    return sessionId + ":" + chapter;
  }

  function renderDiscussionNotes(story) {
    var section = $("discussion-notes");
    section.classList.toggle("hidden", !currentSession);
    if (!currentSession) return;
    var chapter = Number(currentSession.chapter);
    var draft = discussionDrafts.get(discussionKey(currentSession.id, chapter));
    var value = draft ? draft.text : window.StoryBridge.discussionNote(currentSession, chapter);
    var input = $("discussion-note");
    if (input.value !== value) input.value = value;
    var awaitingCharacters = Boolean(currentSession.character_setup && !currentSession.generated_story && !currentSession.ended);
    input.disabled = Boolean(currentSession.ended_by_parent || endingSession || updatingStory || signingOut || choiceBusy || awaitingCharacters);
    $("retry-discussion-note").classList.toggle("hidden", !discussionSaveError);
    $("discussion-note-status").textContent = discussionSaveError ||
      (discussionSavePromise || discussionDrafts.size ? "Saving notes. Wait for confirmation before choosing." :
        (chapter >= window.StoryBridge.chapterCount(currentSession) - 1 ?
          "Final chapter: notes are shared, but there is no next chapter to generate." :
          discussionSaveNotice) || (awaitingCharacters ? "Wait for the opening story before adding notes." :
          "Notes save automatically. Save confirmation appears here."));
  }

  async function saveDiscussionDrafts() {
    while (discussionDrafts.size) {
      var entry = discussionDrafts.entries().next().value;
      var key = entry[0];
      var draft = entry[1];
      var result;
      try {
        result = await client.rpc("parent_save_discussion_note", {
          p_session_id: draft.sessionId,
          p_chapter: draft.chapter,
          p_note: draft.text
        });
        if (result.error) throw result.error;
        if (!result.data || Number(result.data.chapter) !== draft.chapter ||
            !Number.isSafeInteger(Number(result.data.current_chapter))) {
          throw new Error("The server returned an invalid save confirmation.");
        }
      } catch (error) {
        discussionSaveError = "Notes not saved: " + (error.message || "Connection failed.") + " Retry before choosing.";
        return false;
      }
      if (currentSession && currentSession.id === draft.sessionId) {
        var savedNotes = Object.assign({}, currentSession.discussion_notes);
        if (draft.text.trim()) savedNotes[draft.chapter] = draft.text;
        else delete savedNotes[draft.chapter];
        currentSession.discussion_notes = savedNotes;
        discussionWriteVersion += 1;
      }
      if (discussionDrafts.get(key) === draft) discussionDrafts.delete(key);
      discussionSaveNotice = Number(result.data.current_chapter) > draft.chapter ?
        "An earlier chapter's note was saved after the story moved on; it can influence later chapters." :
        "Notes saved. Players can see them.";
    }
    return true;
  }

  function flushDiscussionNotes() {
    if (discussionSaveTimer !== null) {
      window.clearTimeout(discussionSaveTimer);
      discussionSaveTimer = null;
    }
    if (discussionSavePromise) return discussionSavePromise;
    if (!discussionDrafts.size) return Promise.resolve(true);
    discussionSaveError = "";
    discussionSavePromise = saveDiscussionDrafts().then(function (saved) {
      discussionSavePromise = null;
      if (currentSession) renderDiscussionNotes(currentSession);
      return saved;
    });
    if (currentSession) renderDiscussionNotes(currentSession);
    return discussionSavePromise;
  }

  function queueDiscussionNote() {
    if (!currentSession || $("discussion-note").disabled) return;
    var chapter = Number(currentSession.chapter);
    discussionDrafts.set(discussionKey(currentSession.id, chapter), {
      sessionId: currentSession.id,
      chapter: chapter,
      text: $("discussion-note").value
    });
    discussionSaveError = "";
    discussionSaveNotice = "";
    if (discussionSaveTimer !== null) window.clearTimeout(discussionSaveTimer);
    discussionSaveTimer = window.setTimeout(flushDiscussionNotes, 600);
    renderDiscussionNotes(currentSession);
  }

  function updateParticipantFields() {
    var multiple = $("player-mode").value === "multiple";
    var locked = Boolean(currentSession);
    setMessage("player-setup-message", "");
    $("child-count-field").classList.toggle("hidden", !multiple);
    $("child-count-input").disabled = locked || !multiple;
    $("child-count-input").required = multiple;
    $("player-mode").disabled = locked;
    $("character-setup").disabled = locked;
    renderParticipantNameFields(locked);
    var collapsed = locked || playersConfirmed;
    $("player-setup").classList.toggle("hidden", collapsed);
    $("player-summary").classList.toggle("hidden", !collapsed);
    $("edit-players").classList.toggle("hidden", locked);
    if (collapsed) updateParticipantSummary();
  }

  function updateParticipantSummary() {
    var count = $("player-mode").value === "single" ? 1 : Number($("child-count-input").value);
    var participants = childParticipants.length ?
      childParticipants.map(function (participant) {
        return { name: participant.label, gender: participant.gender };
      }) :
      participantValues.slice(0, count);
    if (currentSession && !participants.some(function (participant) { return participant.name; }) &&
        currentSession.hero) {
      participants = [{ name: currentSession.hero, gender: currentSession.hero_gender }];
    }
    var names = participants.filter(function (participant) {
      return participant.name;
    }).map(function (participant) {
      var appearance = participant.gender === "boy" ?
        ($("story-audience").value === "adult" ? "man" : "boy") :
        ($("story-audience").value === "adult" ? "woman" : "girl");
      return participant.name + " (" + appearance + " illustrations)";
    });
    $("player-summary-title").textContent = currentSession ?
      "Players locked for this adventure" :
      (count === 1 ? "1 player confirmed" : count + " players confirmed");
    $("player-summary-names").textContent = names.join(", ") ||
      (currentSession ? "Player details are saved for this adventure." : "");
  }

  function confirmPlayers() {
    try {
      participantValues = getParticipants();
      playersConfirmed = true;
      updateParticipantFields();
      setMessage("studio-message", "Player details confirmed. Continue with the story settings.", true);
      $("story-audience").focus();
    } catch (error) {
      setMessage("player-setup-message", error.message);
      var firstNameInput = $("participant-name-0");
      if (firstNameInput) firstNameInput.focus();
    }
  }

  function renderParticipantNameFields(locked) {
    var container = $("participant-name-inputs");
    var count = $("player-mode").value === "single" ? 1 : Number($("child-count-input").value);
    var adultAudience = $("story-audience").value === "adult";
    container.replaceChildren();
    $("participant-names-note").textContent = currentSession ?
      "Player names, illustration choices, and links are set for this adventure. Start a new session to change them." :
      $("character-setup").value === "yes" ?
      "Enter a player name for each invitation. Characters are created after players join." :
      count === 1 ? "Enter a player name and choose how they should appear in illustrations." :
      "Enter a unique name and choose an illustration style for every player.";
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumParticipants) return;
    while (participantValues.length < count) participantValues.push({ name: "", gender: "girl" });

    for (var index = 0; index < count; index += 1) {
      var row = document.createElement("div");
      row.className = "field-grid participant-entry";
      var nameField = document.createElement("div");
      var nameLabel = document.createElement("label");
      nameLabel.className = "field-label";
      nameLabel.htmlFor = "participant-name-" + index;
      nameLabel.textContent = $("character-setup").value === "yes" ?
        (count === 1 ? "Player name" : "Player " + (index + 1) + " name") :
        count === 1 ? "Name for the story" : "Player " + (index + 1) + " name";
      var nameInput = document.createElement("input");
      nameInput.id = "participant-name-" + index;
      nameInput.type = "text";
      nameInput.maxLength = 24;
      nameInput.autocomplete = "off";
      nameInput.placeholder = "Enter a name";
      nameInput.required = true;
      nameInput.value = participantValues[index].name;
      nameInput.disabled = locked;
      nameInput.addEventListener("input", function (nameIndex) {
        return function (event) {
          participantValues[nameIndex].name = event.target.value;
          previewDraft();
        };
      }(index));
      nameField.append(nameLabel, nameInput);
      var genderField = document.createElement("div");
      var genderLabel = document.createElement("label");
      genderLabel.className = "field-label";
      genderLabel.htmlFor = "participant-gender-" + index;
      genderLabel.textContent = count === 1 ? "Illustration appearance" : "Player " + (index + 1) + " illustration appearance";
      var genderSelect = document.createElement("select");
      genderSelect.id = "participant-gender-" + index;
      [["girl", adultAudience ? "Woman" : "Girl"], ["boy", adultAudience ? "Man" : "Boy"]].forEach(function (option) {
        var element = document.createElement("option");
        element.value = option[0];
        element.textContent = option[1];
        genderSelect.appendChild(element);
      });
      genderSelect.value = participantValues[index].gender;
      genderSelect.disabled = locked;
      genderSelect.addEventListener("change", function (genderIndex) {
        return function (event) {
          participantValues[genderIndex].gender = event.target.value;
          previewDraft();
        };
      }(index));
      genderField.append(genderLabel, genderSelect);
      row.append(nameField, genderField);
      container.appendChild(row);
    }
  }

  function getParticipants() {
    var count = $("player-mode").value === "single" ? 1 : Number($("child-count-input").value);
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumParticipants) {
      throw new Error("Choose a whole number of players between 1 and " + maximumParticipants + ".");
    }
    var participants = [];
    var normalizedNames = new Set();
    for (var index = 0; index < count; index += 1) {
      var input = $("participant-name-" + index);
      var name = input ? input.value.trim() : "";
      if (!name || name.length > 24) {
        throw new Error("Enter a name of 1 to 24 characters for every player.");
      }
      var normalizedName = name.toLocaleLowerCase();
      if (normalizedNames.has(normalizedName)) {
        throw new Error("Each player needs a different name so their private links are easy to tell apart.");
      }
      normalizedNames.add(normalizedName);
      var gender = $("participant-gender-" + index).value;
      if (gender !== "girl" && gender !== "boy") {
        throw new Error("Choose an illustration gender for every player.");
      }
      participants.push({ name: name, gender: gender });
    }
    return participants;
  }

  function getChapterCount() {
    var count = Number($("chapter-count-input").value);
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumChapterCount) {
      throw new Error("Choose a positive whole number of chapters within the supported timer range.");
    }
    return count;
  }

  function getChallengeCount(chapterCount) {
    var value = $("challenge-count-input").value.trim();
    var count = Number(value);
    if (!value || !Number.isSafeInteger(count) || count < 0 || count >= chapterCount) {
      throw new Error("Choose a whole number of challenges from 0 to " + (chapterCount - 1) + ".");
    }
    return count;
  }

  function updateDuration() {
    var count = Number($("chapter-count-input").value);
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumChapterCount) {
      $("duration-title").textContent = "Choose a valid chapter count";
      $("duration-detail").textContent = "Use a positive whole number.";
      $("duration-total").textContent = "";
      return;
    }
    var minutes = count * 3;
    $("challenge-count-input").max = String(count - 1);
    $("duration-title").textContent = "A " + minutes + "-minute Adventure";
    $("duration-detail").textContent = count + " story moments, each with three active minutes. Challenges pause the timer.";
    $("duration-total").textContent = "~" + minutes + " min";
  }

  function setMessage(id, message, success) {
    var element = $(id);
    element.textContent = message || "";
    element.classList.toggle("success", Boolean(success));
  }

  function handleExampleImageError() {
    var image = $("preview-image");
    if (image.getAttribute("src") !== "example-story.jpg") return;
    image.classList.add("hidden");
    image.parentElement.classList.remove("has-generated-image");
    setMessage("studio-message", "The example illustration couldn't load. Check that example-story.jpg was published.");
  }

  function setAuthenticated(isAuthenticated) {
    $("auth-card").classList.toggle("hidden", isAuthenticated);
    $("studio").classList.toggle("hidden", !isAuthenticated);
    $("reset-fields").classList.toggle("hidden", !isAuthenticated);
    $("sign-out").classList.toggle("hidden", !isAuthenticated);
  }

  function storyValues(chapterCount, participantCount, savedParticipants) {
    var count = chapterCount === undefined ? getChapterCount() : chapterCount;
    var participants = savedParticipants || getParticipants();
    return {
      hero: participants[0].name,
      participants: participants,
      hero_gender: participants[0].gender,
      concept: $("concept").value.trim() || window.StoryBridge.defaultConcept,
      audience: $("story-audience").value,
      tone: $("story-tone").value,
      chapter_count: count,
      challenge_count: getChallengeCount(count),
      challenge_source: $("challenge-source").value,
      teamwork_challenges: $("teamwork-challenges").value === "yes",
      personalized_ending: $("personalized-ending").value === "yes",
      character_setup: $("character-setup").value === "yes",
      participant_count: participantCount === undefined ? participants.length : participantCount,
      chapter: 0,
      last_choice_index: null,
      started: false,
      paused: true,
      image_safety_paused: false,
      remaining_seconds: count * 180,
      choice_override: false,
      timer_updated_at: null,
      ended: false,
      ended_by_parent: false,
      discussion_notes: {}
    };
  }

  async function generateStory(values, sessionId) {
    var result = await client.functions.invoke("story-ai", {
      body: {
        action: "create",
        session_id: sessionId,
        hero: values.hero,
        participants: values.participants,
        hero_gender: values.hero_gender,
        concept: values.concept,
        audience: values.audience,
        tone: values.tone,
        chapter_count: values.chapter_count,
        personalized_ending: values.personalized_ending
      }
    });
    if (result.error) {
      throw new Error("AI story generation failed: " + await window.StoryBridge.edgeErrorMessage(result.error));
    }
    if (!result.data || !result.data.generated_story ||
        !Array.isArray(result.data.generated_story.chapters) ||
        result.data.generated_story.chapters.length !== 1) {
      throw new Error("The AI service returned an incomplete adventure. Please try again.");
    }
    return result.data.generated_story;
  }

  function imagePaths(story) {
    if (!story || !Array.isArray(story.chapters)) return [];
    return story.chapters.map(function (chapter) {
      return chapter && typeof chapter.image_path === "string" ? chapter.image_path : "";
    }).filter(Boolean);
  }

  async function removeImages(paths, sessionId) {
    for (var start = 0; start < paths.length; start += 18) {
      var result = await client.functions.invoke("story-ai", {
        body: { action: "cleanup", session_id: sessionId, paths: paths.slice(start, start + 18) }
      });
      if (result.error) {
        throw new Error("Old illustrations couldn't be removed: " + await window.StoryBridge.edgeErrorMessage(result.error));
      }
    }
  }

  function previewDraft() {
    if (!currentSession) return;
    var firstNameInput = $("participant-name-0");
    var firstGenderInput = $("participant-gender-0");
    var firstName = firstNameInput ? firstNameInput.value.trim() : "";
    var draft = Object.assign({}, currentSession, {
      hero: currentSession.character_setup ? currentSession.hero : firstName || "Young hero",
      hero_gender: currentSession.character_setup ? currentSession.hero_gender :
        firstGenderInput ? firstGenderInput.value : currentSession.hero_gender,
      concept: $("concept").value.trim() || window.StoryBridge.defaultConcept,
      audience: $("story-audience").value,
      tone: $("story-tone").value,
      challenge_count: Number($("challenge-count-input").value),
      challenge_source: $("challenge-source").value,
      teamwork_challenges: $("teamwork-challenges").value === "yes",
      personalized_ending: $("personalized-ending").value === "yes"
    });
    var changed = draft.hero !== currentSession.hero || draft.concept !== currentSession.concept ||
      draft.hero_gender !== currentSession.hero_gender || draft.audience !== currentSession.audience ||
      draft.tone !== currentSession.tone || draft.challenge_count !== currentSession.challenge_count ||
      draft.challenge_source !== (currentSession.challenge_source || "builtin") ||
      draft.teamwork_challenges !== Boolean(currentSession.teamwork_challenges) ||
      draft.personalized_ending !== Boolean(currentSession.personalized_ending);
    var awaitingCharacters = Boolean(currentSession.character_setup && !currentSession.generated_story && !currentSession.ended);
    $("preview-generation-note").textContent = awaitingCharacters ?
      "The opening story will be generated when all characters are saved." :
      changed ? "Showing the saved adventure. Select Update Story to apply your settings." : "";
    $("preview-generation-note").classList.toggle("hidden", !changed && !awaitingCharacters);
    showPreview(currentSession);
  }

  function showPreview(story) {
    var count = window.StoryBridge.chapterCount(story);
    var index = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    var scene = window.StoryBridge.sceneForChapter(story, index);
    var awaitingCharacters = Boolean(story.character_setup && !story.generated_story && !story.ended);
    $("preview-waiting").classList.toggle("hidden", !awaitingCharacters);
    $("preview-storybook").classList.toggle("hidden", awaitingCharacters);
    $("preview-storybook").classList.toggle("adult-audience", story.audience === "adult");
    $("preview-activity-title").textContent = story.audience === "adult" ? "Discuss at the Table" : "Try This Together";
    window.StoryBridge.showChapterImage($("preview-image"), story, index);
    $("preview-emoji").textContent = scene.emoji;
    $("preview-label").textContent = window.StoryBridge.chapterName(story, index).toUpperCase();
    $("preview-step").textContent = "CHAPTER " + (index + 1) + " OF " + count;
    $("preview-title").textContent = window.StoryBridge.chapterTitle(story, index);
    $("preview-copy").textContent = window.StoryBridge.sceneText(story);
    $("preview-activity").textContent = window.StoryBridge.chapterActivity(story);
    var challenge = story.challenge;
    var challengePreview = $("preview-challenge");
    challengePreview.classList.toggle("hidden", !challenge || story.ended);
    $("preview-challenge-options").replaceChildren();
    if (challenge && !story.ended) {
      if (challengePreview.dataset.challengeId !== challenge.id) {
        challengePreview.open = false;
        challengePreview.dataset.challengeId = challenge.id;
      }
      var validChallenge = typeof challenge.id === "string" && typeof challenge.question === "string" &&
        Array.isArray(challenge.options) && challenge.options.length === 3 &&
        challenge.options.every(function (option) { return typeof option === "string"; });
      var generating = challenge.status === "pending" || challenge.status === "generating";
      var failed = challenge.status === "failed";
      var skipped = challenge.status === "skipped";
      $("preview-challenge-question").textContent = validChallenge ? challenge.question :
        skipped ? "The Game Master skipped this challenge." :
        generating ? "Preparing a story-inspired challenge..." :
        failed ? "The AI challenge couldn't be generated." : "This challenge couldn't be displayed.";
      if (validChallenge) challenge.options.forEach(function (option) {
        var item = document.createElement("li");
        item.textContent = option;
        $("preview-challenge-options").appendChild(item);
      });
      $("preview-challenge-status").textContent = skipped ? "Skipped." :
        failed ? "Generate a replacement or skip." :
        generating ? "Preparing; the timer is paused." :
        !validChallenge ? "Generate a replacement or skip." :
        story.challenge_solved ? (story.choice_override ? "Solved. The timer was unlocked early." :
          "Solved. The story choice still follows the timer.") :
          participantNameForSlot(window.StoryBridge.activeTurnSlot(story)) + " answers on their player page; timer paused.";
      if (challengeGenerationErrorId === challenge.id && challengeGenerationError && generating) {
        $("preview-challenge-status").textContent = challengeGenerationError;
      }
      $("challenge-controls").classList.toggle("hidden", Boolean(story.challenge_solved));
      $("replace-challenge").disabled = challengeControlBusy || endingSession || updatingStory;
      $("skip-challenge").disabled = challengeControlBusy || endingSession || updatingStory;
    }
    renderDiscussionNotes(story);
    $("preview-clock").textContent = window.StoryBridge.formatTime(story.remaining_seconds) + " adventure";
    $("preview-progress").style.width = ((index + 1) / count * 100) + "%";
    $("preview-choices").replaceChildren();
    if (story.ended) {
      $("preview-guidance").textContent = "Adventure complete. You shared all " + count + " story moments together.";
      return;
    }
    if (index >= count - 1) {
      updatePreviewGuidance(story);
      return;
    }
    window.StoryBridge.chapterChoices(story).forEach(function (choice, choiceIndex) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "choice";
      button.textContent = (choiceIndex === 0 ? "✦  " : "➜  ") + choice;
      button.disabled = choiceBusy || !window.StoryBridge.canChoose(story);
      button.addEventListener("click", function () { selectPreviewChoice(choiceIndex); });
      $("preview-choices").appendChild(button);
    });
    updatePreviewGuidance(story);
  }

  function participantNameForSlot(slot) {
    var participant = childParticipants.find(function (item) { return item.slot === slot; });
    return participant ? participant.label : "Player " + (slot + 1);
  }

  function updatePreviewGuidance(story) {
    var previewOwnsTurn = window.StoryBridge.canChooseForSlot(story, 0);
    var turnMessage = Number(story.participant_count) > 1 &&
      Number(story.chapter) < window.StoryBridge.chapterCount(story) - 1 &&
      window.StoryBridge.activeTurnSlot(story) !== 0 ?
      "It's " + participantNameForSlot(window.StoryBridge.activeTurnSlot(story)) + "'s turn. Everyone can enjoy the story together." :
      window.StoryBridge.choiceGateMessage(story);
    $("preview-guidance").textContent = choiceBusy ?
      "AI is creating the next story moment and illustration..." :
      timerAtZeroSync ? "Checking the adventure timer..." :
      story.image_safety_paused ?
        "The image service's safety check rejected an illustration. The timer is paused. Resume it and try a different choice, or use Update Story to change the concept and restart." :
      turnMessage;
    $("preview-choices").querySelectorAll("button").forEach(function (button) {
      button.disabled = choiceBusy || timerAtZeroSync || !previewOwnsTurn;
    });
  }

  function renderParticipantLinks(sessionId) {
    var container = $("participant-links");
    if (container.dataset.sessionId === sessionId) return;
    container.dataset.sessionId = sessionId;
    container.replaceChildren();
    childParticipants.forEach(function (participant) {
      var invite = document.createElement("section");
      invite.className = "participant-invite";
      var name = document.createElement("strong");
      name.textContent = participant.label;
      var codeRow = document.createElement("div");
      codeRow.className = "join-code-row";
      var codeValue = document.createElement("span");
      codeValue.className = "join-code-value";
      var copyCode = document.createElement("button");
      copyCode.className = "button button-outline";
      copyCode.type = "button";
      copyCode.textContent = "Copy code";
      copyCode.setAttribute("aria-label", "Copy " + participant.label + "'s code");
      copyCode.disabled = true;
      var newCode = document.createElement("button");
      newCode.className = "button button-outline";
      newCode.type = "button";
      newCode.textContent = "New code";
      newCode.setAttribute("aria-label", "Create a new code for " + participant.label);
      var codeStatus = document.createElement("p");
      codeStatus.className = "join-code-status";
      codeStatus.setAttribute("role", "status");
      copyCode.addEventListener("click", async function () {
        try {
          await navigator.clipboard.writeText(codeValue.textContent);
          window.StoryBridge.toast(participant.label + "'s code copied.");
        } catch (error) {
          codeStatus.textContent = "Copy wasn't available. Please type the displayed code into your message.";
        }
      });
      async function generateCode() {
        newCode.disabled = true;
        copyCode.disabled = true;
        codeStatus.textContent = "Creating a private code...";
        try {
          var code = window.StoryBridge.makeJoinCode();
          var encrypted = await window.StoryBridge.encryptJoinToken(code, participant.token);
          var result = await client.rpc("parent_create_join_code", {
            p_session_id: sessionId,
            p_slot: participant.slot,
            p_token_hash: await window.StoryBridge.hashToken(participant.token),
            p_code_hash: await window.StoryBridge.hashToken(code),
            p_encrypted_token: encrypted.encryptedToken,
            p_token_iv: encrypted.iv
          });
          if (result.error) throw result.error;
          if (!result.data || !result.data.expires_at) throw new Error("Missing expiry returned by the server.");
          var expires = new Date(result.data.expires_at);
          if (!Number.isFinite(expires.getTime())) throw new Error("Invalid expiry returned by the server.");
          if (!currentSession || currentSession.id !== sessionId) return;
          codeValue.textContent = code.slice(0, 5) + "-" + code.slice(5);
          copyCode.disabled = false;
          codeStatus.textContent = "One use. Expires at " + expires.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ".";
        } catch (error) {
          if (!currentSession || currentSession.id !== sessionId) return;
          codeStatus.textContent = "Couldn't create a code: " + (error.message || "Connection failed.") +
            " Try New code. Any previous code may still work until it expires.";
          copyCode.disabled = !codeValue.textContent;
        } finally {
          newCode.disabled = false;
        }
      }
      newCode.addEventListener("click", generateCode);
      codeRow.append(codeValue, copyCode, newCode);
      var details = document.createElement("details");
      var summary = document.createElement("summary");
      summary.textContent = "Or share a private link";
      var row = document.createElement("div");
      row.className = "share-row";
      var link = document.createElement("input");
      link.type = "text";
      link.readOnly = true;
      link.value = new URL("story.html?token=" + encodeURIComponent(participant.token), window.location.href).href;
      link.setAttribute("aria-label", participant.label + " private story link");
      var copy = document.createElement("button");
      copy.className = "button button-outline";
      copy.type = "button";
      copy.textContent = "Copy " + participant.label + " link";
      copy.addEventListener("click", async function () {
        try {
          await navigator.clipboard.writeText(link.value);
          window.StoryBridge.toast(participant.label + "'s private link copied.");
        } catch (error) {
          link.select();
          setMessage("studio-message", "Copy wasn't available. " + participant.label + "'s link is selected so you can copy it.");
        }
      });
      row.append(link, copy);
      details.append(summary, row);
      invite.append(name, codeRow, codeStatus, details);
      container.appendChild(invite);
      generateCode();
    });
  }

  function renderParticipantReadiness() {
    var hasSession = Boolean(currentSession);
    var groupSession = hasSession && Number(currentSession.participant_count) > 1;
    $("player-readiness").classList.toggle("hidden", !hasSession);
    if (!hasSession) return;

    var expectedCount = Number(currentSession.participant_count);
    var readyCount = participantStatuses.filter(function (participant) {
      return Boolean(participant.ready_at);
    }).length;
    var onlineCount = participantStatuses.filter(function (participant) {
      var lastSeen = Date.parse(participant.last_seen_at || "");
      return Number.isFinite(lastSeen) && Date.now() - lastSeen < 15000;
    }).length;
    var allReady = participantStatuses.length === expectedCount && readyCount === expectedCount;
    $("readiness-summary").textContent = readinessError ?
      "Player status unavailable: " + readinessError :
      (groupSession ? readyCount + "/" + expectedCount + " ready · " : "") +
        onlineCount + "/" + expectedCount + " connected";

    var list = $("readiness-list");
    list.replaceChildren();
    participantStatuses.forEach(function (participant) {
      var lastSeen = Date.parse(participant.last_seen_at || "");
      var connected = Number.isFinite(lastSeen) && Date.now() - lastSeen < 15000;
      var ready = Boolean(participant.ready_at);
      var row = document.createElement("div");
      row.className = "readiness-row";
      var name = document.createElement("span");
      name.className = "readiness-name";
      name.textContent = participant.label;
      var state = document.createElement("span");
      state.className = "readiness-state " + (ready ? "ready" : connected ? "connected" : "");
      state.textContent = groupSession ?
        (ready ? (connected ? "Ready · online" : "Ready · offline") :
          connected ? "Online · not ready" : "Not connected") :
        (connected ? "Online" : "Not connected");
      var release = document.createElement("button");
      release.type = "button";
      release.className = "readiness-release";
      release.textContent = "Release";
      release.setAttribute("aria-label", "Release " + participant.label + "'s player connection");
      release.disabled = !(Date.parse(participant.connection_expires_at || "") > Date.now());
      release.addEventListener("click", async function () {
        if (!window.confirm("Release " + participant.label + "'s connection? Their current device will be disconnected.")) return;
        var sessionId = currentSession && currentSession.id;
        if (!sessionId) return;
        release.disabled = true;
        try {
          var result = await client.rpc("parent_release_player_connection", {
            p_session_id: sessionId,
            p_slot: participant.slot
          });
          if (result.error) throw result.error;
          if (currentSession && currentSession.id === sessionId) {
            await refreshParticipantReadiness(sessionId);
            window.StoryBridge.toast(participant.label + "'s connection was released.");
          }
        } catch (error) {
          release.disabled = false;
          setMessage("studio-message", "Couldn't release the player connection: " + error.message);
        }
      });
      row.append(name, state, release);
      list.appendChild(row);
    });

    if (!groupSession) {
      $("start-early").classList.add("hidden");
      return;
    }
    var waitingForReady = !currentSession.started && !allReady;
    $("toggle-timer").textContent = currentSession.ended ?
      (currentSession.ended_by_parent ? "Ended by Game Master" : "Adventure complete") :
      currentSession.remaining_seconds <= 0 ? "Timer finished" :
      waitingForReady ? "Waiting for everyone" :
      currentSession.paused ? (currentSession.started ? "Resume timer" : "Start timer") :
      window.StoryBridge.hasPendingChallenge(currentSession) ? "Pause after challenge" : "Pause timer";
    $("toggle-timer").disabled = Boolean(currentSession.ended || currentSession.remaining_seconds <= 0 || timerAtZeroSync || imageResumeBusy ||
      waitingForReady || (currentSession.character_setup && !currentSession.generated_story));
    $("start-early").classList.toggle("hidden", !waitingForReady || currentSession.ended);
    $("start-early").disabled = Boolean(endingSession || timerAtZeroSync ||
      (currentSession.character_setup && !currentSession.generated_story));
  }

  async function refreshParticipantReadiness(sessionId) {
    if (!currentSession || currentSession.id !== sessionId) return;
    var result;
    try {
      result = await client.from("adventure_participants")
        .select("slot,label,last_seen_at,ready_at,connection_expires_at,gender,character_name,character_strength,character_item")
        .eq("session_id", sessionId)
        .order("slot");
    } catch (error) {
      readinessError = error.message || "Connection failed.";
      renderParticipantReadiness();
      renderCharacterReview();
      return;
    }
    if (result.error) {
      readinessError = result.error.message;
      renderParticipantReadiness();
      renderCharacterReview();
      return;
    }
    if (!currentSession || currentSession.id !== sessionId) return;
    participantStatuses = result.data || [];
    readinessError = "";
    renderParticipantReadiness();
    renderCharacterReview();
    maybeCreateOpening();
  }

  function showSession(story) {
    if (!currentSession || currentSession.id !== story.id) {
      characterGenerationFailed = false;
      characterStatus = "";
    }
    currentSession = story;
    renderStoryTwist();
    renderCharacterReview();
    if (story.challenge && story.challenge.id === challengeGenerationErrorId &&
        (story.challenge.status === "ready" || story.challenge_solved)) {
      if ($("studio-message").textContent === challengeGenerationError) setMessage("studio-message", "");
      challengeGenerationError = "";
      challengeGenerationErrorId = "";
    }
    updateParticipantFields();
    $("active-adventure").classList.remove("hidden");
    $("studio-workspace").classList.add("has-session");
    $("studio").classList.add("session-active");
    $("update-session").disabled = false;
    $("create-session").textContent = "✦  Create Another Linked Adventure";
    renderParticipantLinks(story.id);
    var turnLabel = Number(story.participant_count) > 1 && !story.ended &&
      Number(story.chapter) < window.StoryBridge.chapterCount(story) - 1 ?
      " · " + participantNameForSlot(window.StoryBridge.activeTurnSlot(story)) + "'s turn" : "";
    $("session-status").textContent = (story.ended ?
      (story.ended_by_parent ? "Ended by Game Master" : "Adventure complete") :
      story.character_setup && !story.generated_story ? "Waiting for characters" :
      story.remaining_seconds <= 0 ? "Waiting for players to finish" :
      story.image_safety_paused ? "Paused: illustration safety check" :
      story.started ? (story.paused ? "Adventure paused" :
        window.StoryBridge.hasPendingChallenge(story) ? "Timer paused for challenge" : "Adventure in progress") : "Ready to begin") + turnLabel;
    $("parent-clock").textContent = window.StoryBridge.formatTime(story.remaining_seconds);
    $("toggle-timer").textContent = story.ended ?
      (story.ended_by_parent ? "Adventure ended" : "Adventure complete") :
      story.remaining_seconds <= 0 ? "Timer finished" :
      story.paused ? (story.started ? "Resume timer" : "Start timer") :
      window.StoryBridge.hasPendingChallenge(story) ? "Pause after challenge" : "Pause timer";
    $("toggle-timer").disabled = Boolean(story.ended || story.remaining_seconds <= 0 || timerAtZeroSync || imageResumeBusy ||
      (story.character_setup && !story.generated_story));
    $("update-session").disabled = Boolean(story.ended_by_parent || (story.character_setup && !story.generated_story));
    $("unlock-choice").textContent = story.choice_override ? "Choice Unlocked" : "Unlock Next Choice";
    $("unlock-choice").title = story.started ?
      "Unlock the timer early; any chapter challenge must still be solved." :
      "Start the timer before unlocking an early choice.";
    $("unlock-choice").disabled = Boolean(!story.started || story.ended ||
      Number(story.chapter) >= window.StoryBridge.chapterCount(story) - 1 ||
      story.choice_override || timerAtZeroSync || window.StoryBridge.secondsUntilNextChoice(story) === 0);
    renderParticipantReadiness();
    previewDraft();
    maybeGenerateChallenge(story);
  }

  async function maybeGenerateChallenge(session) {
    var challenge = session && session.challenge;
    if (!challenge || session.ended || session.challenge_solved || challenge.source !== "ai" ||
        typeof challenge.id !== "string") return;
    var lastAttempt = challengeAttempts.get(challenge.id);
    var expired = challenge.status === "generating" &&
      Date.now() - Date.parse(challenge.generation_started_at || "") >= 180000;
    if (!(challenge.status === "pending" && !lastAttempt) &&
        !(expired && (!lastAttempt || Date.now() - lastAttempt >= 180000))) return;
    challengeAttempts.set(challenge.id, Date.now());
    try {
      var result = await client.functions.invoke("story-ai", {
        body: { action: "generate_challenge", session_id: session.id, challenge_id: challenge.id }
      });
      if (result.error) throw new Error(await window.StoryBridge.edgeErrorMessage(result.error));
      if (!result.data || typeof result.data.claimed !== "boolean") {
        throw new Error("The AI service returned an invalid challenge confirmation.");
      }
      if (currentSession && currentSession.id === session.id && currentSession.challenge &&
          currentSession.challenge.id === challenge.id) {
        challengeGenerationError = "";
        challengeGenerationErrorId = "";
        await pollSession();
      }
    } catch (error) {
      if (currentSession && currentSession.id === session.id && currentSession.challenge &&
          currentSession.challenge.id === challenge.id) {
        challengeGenerationErrorId = challenge.id;
        challengeGenerationError = "AI challenge failed: " + error.message + " Generate a replacement or skip.";
        setMessage("studio-message", challengeGenerationError);
        previewDraft();
      }
    }
  }

  async function manageChallenge(action) {
    if (!currentSession || !currentSession.challenge || currentSession.challenge_solved ||
        challengeControlBusy || endingSession || updatingStory) return;
    if (action === "skip" && !window.confirm("Skip this challenge? The timer resumes unless the adventure is manually paused.")) return;
    var sessionId = currentSession.id;
    var challengeId = currentSession.challenge.id;
    challengeControlBusy = true;
    previewDraft();
    try {
      var result = await client.rpc("parent_manage_challenge", {
        p_session_id: sessionId, p_challenge_id: challengeId, p_action: action
      });
      if (result.error) throw result.error;
      if (!result.data || !result.data.challenge) throw new Error("Invalid challenge confirmation.");
      if (!currentSession || currentSession.id !== sessionId) return;
      challengeWriteVersion += 1;
      challengeGenerationError = "";
      challengeGenerationErrorId = "";
      showSession(result.data);
      tickLocalTimer();
      setMessage("studio-message", action === "skip" ? "Challenge skipped." : "Creating an AI replacement.", true);
    } catch (error) {
      setMessage("studio-message", "Couldn't update the challenge: " + error.message);
    } finally {
      challengeControlBusy = false;
      if (currentSession) previewDraft();
    }
  }

  function stopLocalTimer() {
    if (localTimer !== null) {
      window.clearInterval(localTimer);
      localTimer = null;
    }
  }

  function tickLocalTimer() {
    stopLocalTimer();
    if (!currentSession || currentSession.paused || currentSession.ended ||
        window.StoryBridge.hasPendingChallenge(currentSession)) return;
    localTimer = window.setInterval(function () {
      if (!currentSession) {
        stopLocalTimer();
        return;
      }
      if (currentSession.remaining_seconds <= 0) {
        stopLocalTimer();
        if (!currentSession.ended && !timerAtZeroSync) {
          timerAtZeroSync = true;
          $("toggle-timer").disabled = true;
          updatePreviewGuidance(currentSession);
          saveTimer();
        }
        return;
      }
      currentSession.remaining_seconds -= 1;
      $("parent-clock").textContent = window.StoryBridge.formatTime(currentSession.remaining_seconds);
      $("preview-clock").textContent = window.StoryBridge.formatTime(currentSession.remaining_seconds) + " adventure";
      if (currentSession.remaining_seconds === 0) {
        timerAtZeroSync = true;
        $("toggle-timer").disabled = true;
        $("session-status").textContent = "Checking adventure timer...";
        updatePreviewGuidance(currentSession);
        stopLocalTimer();
        saveTimer();
        return;
      }
      $("session-status").textContent = "Adventure in progress";
      updatePreviewGuidance(currentSession);
      if (Date.now() - lastTimerSync >= 15000) saveTimer();
    }, 1000);
  }

  async function saveTimer(allowEarly) {
    if (!currentSession) return false;
    lastTimerSync = Date.now();
    var sessionId = currentSession.id;
    var result;
    try {
      result = await client.rpc("parent_set_timer", {
        p_session_id: sessionId,
        p_remaining_seconds: currentSession.remaining_seconds,
        p_paused: currentSession.paused,
        p_allow_early: Boolean(allowEarly)
      });
    } catch (error) {
      setMessage("studio-message", "Timer sync failed: " + error.message);
      retryTimerAtZero(sessionId);
      return false;
    }
    if (result.error) {
      setMessage("studio-message", "Timer sync failed: " + result.error.message);
      retryTimerAtZero(sessionId);
      return false;
    }
    if (result.data && currentSession && currentSession.id === sessionId) {
      currentSession = result.data;
      timerAtZeroSync = false;
      showSession(currentSession);
      tickLocalTimer();
    }
    return true;
  }

  function retryTimerAtZero(sessionId) {
    if (!currentSession || currentSession.id !== sessionId ||
        currentSession.remaining_seconds > 0 || currentSession.ended) return;
    window.setTimeout(function () {
      if (currentSession && currentSession.id === sessionId &&
          currentSession.remaining_seconds <= 0 && !currentSession.ended) saveTimer();
    }, 1000);
  }

  async function pollSession() {
    if (!currentSession || (document.hidden && !(currentSession.character_setup && !currentSession.generated_story)) ||
        endingSession || updatingStory) return false;
    var sessionId = currentSession.id;
    var notesVersion = discussionWriteVersion;
    var challengeVersion = challengeWriteVersion;
    var characterVersion = characterWriteVersion;
    var result;
    try {
      result = await client.from("adventure_sessions").select("*").eq("id", currentSession.id).maybeSingle();
    } catch (error) {
      setMessage("studio-message", "Couldn't refresh session: " + error.message);
      return false;
    }
    if (result.error) {
      setMessage("studio-message", "Couldn't refresh session: " + result.error.message);
      return false;
    }
    if (endingSession || updatingStory || !currentSession || currentSession.id !== sessionId) return false;
    if (!result.data) return false;
    if (challengeVersion !== challengeWriteVersion || characterVersion !== characterWriteVersion) return false;
    var previousSession = currentSession;
    var timerModeChanged = result.data.paused !== previousSession.paused ||
      result.data.started !== previousSession.started;
    var challengeHoldChanged = window.StoryBridge.hasPendingChallenge(result.data) !==
      window.StoryBridge.hasPendingChallenge(previousSession);
    var sessionEnded = result.data.ended !== previousSession.ended;
    var localRemaining = previousSession.remaining_seconds;
    if (notesVersion !== discussionWriteVersion) {
      result.data.discussion_notes = previousSession.discussion_notes;
    }
    currentSession = result.data;
    if (!timerModeChanged && !challengeHoldChanged && !currentSession.paused && !currentSession.ended) {
      currentSession.remaining_seconds = Math.min(localRemaining, currentSession.remaining_seconds);
    }
    showSession(currentSession);
    if (timerModeChanged || sessionEnded || challengeHoldChanged) tickLocalTimer();
    await refreshParticipantReadiness(sessionId);
    return true;
  }

  async function selectPreviewChoice(choiceIndex) {
    if (choiceBusy || endingSession || timerAtZeroSync ||
        !window.StoryBridge.canChooseForSlot(currentSession, 0)) return;
    if (!childToken) {
      setMessage("studio-message", "Create a linked adventure to enable preview choices.");
      return;
    }
    choiceBusy = true;
    var sessionId = currentSession.id;
    var previousChapter = Number(currentSession.chapter);
    renderDiscussionNotes(currentSession);
    if (!await flushDiscussionNotes()) {
      choiceBusy = false;
      if (currentSession && currentSession.id === sessionId) showSession(currentSession);
      setMessage("studio-message", "Save the discussion notes before choosing.");
      return;
    }
    if (!currentSession || currentSession.id !== sessionId || endingSession) {
      choiceBusy = false;
      return;
    }
    setMessage("studio-message", "AI is creating the next story moment and illustration...");
    updatePreviewGuidance(currentSession);
    var timerSaved = await saveTimer();
    if (!currentSession || currentSession.id !== sessionId || endingSession) {
      choiceBusy = false;
      return;
    }
    if (!timerSaved || !window.StoryBridge.canChooseForSlot(currentSession, 0)) {
      choiceBusy = false;
      showSession(currentSession);
      return;
    }
    var result;
    var requestError;
    try {
      result = await client.functions.invoke("story-ai", {
        body: { action: "advance", token: childToken, choice_index: choiceIndex, as_game_master: true,
          expected_chapter: previousChapter }
      });
    } catch (error) {
      requestError = error;
    }
    if (!currentSession || currentSession.id !== sessionId || endingSession) {
      choiceBusy = false;
      return;
    }
    if (requestError || !result || result.error) {
      var errorMessage = await window.StoryBridge.edgeErrorMessage(requestError || (result && result.error) ||
        new Error("The AI service returned no response."));
      var refreshed = await pollSession();
      choiceBusy = false;
      if (!currentSession || currentSession.id !== sessionId || endingSession) return;
      showSession(currentSession);
      if (Number(currentSession.chapter) > previousChapter) {
        setMessage("studio-message", "The adventure has moved on to the next story moment.", true);
      } else {
        setMessage("studio-message", "Couldn't generate the next story moment: " + errorMessage +
          (refreshed ? "" : " The latest adventure state couldn't be checked; check your connection before trying again."));
      }
      return;
    }
    currentSession = result.data;
    choiceBusy = false;
    showSession(currentSession);
    tickLocalTimer();
    setMessage("studio-message", "The next story moment and illustration are ready.", true);
  }

  async function createSession(event) {
    event.preventDefault();
    if (endingSession || characterBusy) {
      setMessage("studio-message", "Wait for character setup to finish first.");
      return;
    }
    if (!playersConfirmed) {
      try {
        getParticipants();
      } catch (error) {
        setMessage("studio-message", error.message);
        return;
      }
      setMessage("studio-message", "Confirm the player details before creating the adventure.");
      return;
    }
    setMessage("studio-message", "");
    $("create-session").disabled = true;
    $("create-session").textContent = "✦  Generating AI Adventure...";
    var generatedStory = null;
    var sessionId = "";
    try {
      if (!await flushDiscussionNotes()) throw new Error("Save discussion notes before creating another adventure.");
      var values = storyValues();
      sessionId = window.StoryBridge.makeUuid();
      setMessage("studio-message", values.character_setup ?
        "Creating private player invitations..." :
        "Creating your first story moment and illustration with AI. This may take a minute.");
      if (!values.character_setup) generatedStory = await generateStory(values, sessionId);
      var participants = [];
      for (var slot = 0; slot < values.participant_count; slot += 1) {
        participants.push({
          label: values.participants[slot].name,
          gender: values.participants[slot].gender,
          token: window.StoryBridge.makeToken()
        });
        participants[slot].child_token_hash = await window.StoryBridge.hashToken(participants[slot].token);
      }
      var result = await client.from("adventure_sessions").insert({
        id: sessionId,
        parent_id: user.id,
        child_token_hash: participants[0].child_token_hash,
        hero: values.hero,
        hero_gender: values.hero_gender,
        concept: values.concept,
        audience: values.audience,
        tone: values.tone,
        chapter_count: values.chapter_count,
        challenge_count: values.challenge_count,
        challenge_source: values.challenge_source,
        teamwork_challenges: values.teamwork_challenges,
        personalized_ending: values.personalized_ending,
        character_setup: values.character_setup,
        participant_count: values.participant_count,
        generated_story: generatedStory,
        chapter: 0,
        last_choice_index: null,
        started: false,
        paused: true,
        remaining_seconds: values.remaining_seconds,
        ended: false
      }).select("*").single();
      if (result.error) throw result.error;
      var participantSetup = await client.rpc("parent_create_adventure_participants", {
        p_session_id: sessionId,
        p_participants: participants.map(function (participant) {
          return {
            label: participant.label,
            gender: participant.gender,
            child_token_hash: participant.child_token_hash
          };
        })
      });
      if (participantSetup.error) throw participantSetup.error;
      if (!participantSetup.data) throw new Error("The server returned no participant links.");
      childParticipants = participants.map(function (participant, index) {
        return {
          label: participant.label,
          gender: participant.gender,
          token: participant.token,
          slot: index
        };
      });
      participantStatuses = childParticipants.map(function (participant) {
        return {
          slot: participant.slot,
          label: participant.label,
          last_seen_at: null,
          ready_at: null
        };
      });
      readinessError = "";
      childToken = childParticipants[0].token;
      showSession(participantSetup.data);
      $("studio-settings").open = false;
      stopLocalTimer();
      setMessage("studio-message", values.character_setup ?
        "Share each player's private code or link so they can create a character." :
        "Your " + values.chapter_count + "-chapter adventure is ready. Share each player's private code or link.", true);
    } catch (error) {
      var message = error.message || "Couldn't create the session.";
      if (generatedStory) {
        try {
          await removeImages(imagePaths(generatedStory), sessionId);
        } catch (cleanupError) {
          message += " Some generated illustrations may remain in storage: " + cleanupError.message;
        }
      }
      setMessage("studio-message", message);
    } finally {
      $("create-session").disabled = false;
      $("create-session").textContent = currentSession ?
        "✦  Create Another Linked Adventure" : "✦  Create Linked Adventure";
    }
  }

  async function updateAdventure() {
    if (!currentSession || currentSession.ended_by_parent || endingSession || updatingStory ||
        (currentSession.character_setup && !currentSession.generated_story)) return;
    setMessage("studio-message", "");
    $("update-session").disabled = true;
    updatingStory = true;
    renderDiscussionNotes(currentSession);
    var sessionId = currentSession.id;
    var values;
    var previousImagePaths = imagePaths(currentSession.generated_story);
    try {
      if (!await flushDiscussionNotes()) throw new Error("Save discussion notes before updating the story.");
      var savedParticipants = childParticipants.map(function (participant) {
        var saved = participantStatuses.find(function (player) { return player.slot === participant.slot; });
        if (currentSession.character_setup) {
          if (!saved || typeof saved.character_name !== "string" ||
              typeof saved.character_strength !== "string" || typeof saved.character_item !== "string") {
            throw new Error("The saved characters couldn't be loaded. Wait for player check-in and try again.");
          }
          return { name: saved.character_name, gender: saved.gender, strength: saved.character_strength, item: saved.character_item };
        }
        return { name: participant.label, gender: participant.gender };
      });
      if (savedParticipants.length !== Number(currentSession.participant_count)) {
        throw new Error("The adventure's player details couldn't be loaded. Create a new adventure to continue.");
      }
      values = storyValues(currentSession.chapter_count, currentSession.participant_count, savedParticipants);
      setMessage("studio-message", "Generating the first story moment and illustration for the revised adventure. This may take a minute.");
      var generatedStory = await generateStory(values, currentSession.id);
      if (endingSession || !currentSession || currentSession.id !== sessionId || currentSession.ended_by_parent) {
        await removeImages(imagePaths(generatedStory), sessionId);
        return;
      }
      var updateValues = Object.assign({}, values);
      delete updateValues.participants;
      var update = Object.assign(updateValues, { parent_id: user.id, generated_story: generatedStory });
      var result;
      result = await client.from("adventure_sessions").update(update).eq("id", currentSession.id).select("*").single();
      if (result.error) throw result.error;
      var refreshed = await client.from("adventure_sessions").select("*").eq("id", sessionId).single();
      if (refreshed.error || !refreshed.data) {
        throw new Error("The story was saved, but its latest challenge couldn't be loaded. Refresh the session.");
      }
      if (endingSession || !currentSession || currentSession.id !== sessionId) return;
      twistChapter = null;
      showSession(refreshed.data);
      stopLocalTimer();
      try {
        await removeImages(previousImagePaths, currentSession.id);
        setMessage("studio-message", "The shared AI story and illustrations have been updated.", true);
      } catch (cleanupError) {
        setMessage("studio-message", "The story and new illustrations were saved, but old illustrations couldn't be removed from storage: " + cleanupError.message);
      }
    } catch (error) {
      setMessage("studio-message", "Couldn't update the story: " + error.message);
    } finally {
      updatingStory = false;
      $("update-session").disabled = !currentSession || currentSession.ended_by_parent;
      if (currentSession) renderDiscussionNotes(currentSession);
    }
  }

  async function startTimer(allowEarly) {
    if (!currentSession || currentSession.started || currentSession.ended || endingSession || timerAtZeroSync) return;
    if (currentSession.character_setup && !currentSession.generated_story) {
      setMessage("studio-message", "Wait for the characters and opening story to be ready first.");
      return;
    }
    var sessionId = currentSession.id;
    var previousStarted = currentSession.started;
    var previousPaused = currentSession.paused;
    currentSession.started = true;
    currentSession.paused = false;
    showSession(currentSession);
    tickLocalTimer();
    var saved = await saveTimer(allowEarly);
    if (!saved && currentSession && currentSession.id === sessionId) {
      currentSession.started = previousStarted;
      currentSession.paused = previousPaused;
      showSession(currentSession);
      tickLocalTimer();
    }
  }

  async function toggleTimer() {
    if (!currentSession || currentSession.ended || endingSession || timerAtZeroSync || imageResumeBusy) return;
    if (!currentSession.started) {
      return startTimer(false);
    }
    var sessionId = currentSession.id;
    var previousPaused = currentSession.paused;
    if (previousPaused && currentSession.image_safety_paused) {
      imageResumeBusy = true;
      showSession(currentSession);
      try {
        var result = await client.rpc("parent_resume_image_safety_timer", { p_session_id: sessionId });
        if (result.error) throw result.error;
        if (!result.data) throw new Error("The server returned no timer confirmation.");
        if (currentSession && currentSession.id === sessionId) {
          showSession(result.data);
          tickLocalTimer();
        }
      } catch (error) {
        setMessage("studio-message", "Couldn't resume the timer: " + (error.message || "Connection failed."));
      } finally {
        imageResumeBusy = false;
        if (currentSession && currentSession.id === sessionId) showSession(currentSession);
      }
      return;
    }
    currentSession.paused = !previousPaused;
    showSession(currentSession);
    tickLocalTimer();
    var saved = await saveTimer();
    if (!saved && currentSession && currentSession.id === sessionId) {
      currentSession.paused = previousPaused;
      showSession(currentSession);
      tickLocalTimer();
    }
  }

  async function startEarly() {
    if (!currentSession || currentSession.started || currentSession.ended ||
        endingSession || timerAtZeroSync) return;
    var readyCount = participantStatuses.filter(function (participant) {
      return Boolean(participant.ready_at);
    }).length;
    var participantCount = Number(currentSession.participant_count);
    var message = readyCount + " of " + participantCount +
      " players are ready. Start the shared adventure timer anyway?";
    if (!window.confirm(message)) return;
    return startTimer(true);
  }

  async function unlockNextChoice() {
    if (!currentSession || !currentSession.started || currentSession.ended || endingSession ||
        Number(currentSession.chapter) >= window.StoryBridge.chapterCount(currentSession) - 1 ||
        currentSession.choice_override || timerAtZeroSync || window.StoryBridge.secondsUntilNextChoice(currentSession) === 0) return;
    var sessionId = currentSession.id;
    $("unlock-choice").disabled = true;
    setMessage("studio-message", "Unlocking the next choice...");
    try {
      var result = await client.rpc("parent_unlock_next_choice", {
        p_session_id: sessionId
      });
      if (result.error) throw result.error;
      if (!result.data) throw new Error("The server returned no updated adventure.");
      if (!currentSession || currentSession.id !== sessionId) return;
      var localRemaining = currentSession.remaining_seconds;
      currentSession = result.data;
      var syncedRemaining = Number(currentSession.remaining_seconds);
      if (!currentSession.paused && !currentSession.ended && Number.isFinite(syncedRemaining)) {
        currentSession.remaining_seconds = Math.min(localRemaining, syncedRemaining);
      }
      timerAtZeroSync = false;
      showSession(currentSession);
      tickLocalTimer();
      setMessage("studio-message", "The next choice is unlocked.", true);
    } catch (error) {
      if (currentSession && currentSession.id === sessionId) {
        showSession(currentSession);
        setMessage("studio-message", "Couldn't unlock the next choice: " + error.message);
      }
    }
  }

  async function startNewSession() {
    if (endingSession) return;
    if (characterBusy) {
      setMessage("studio-message", "Wait for character setup to finish first.");
      return;
    }
    var sessionId = currentSession && currentSession.id;
    endingSession = true;
    if (currentSession) renderDiscussionNotes(currentSession);
    if (!await flushDiscussionNotes()) {
      endingSession = false;
      if (currentSession) renderDiscussionNotes(currentSession);
      setMessage("studio-message", "Save the discussion notes before ending the session.");
      return;
    }
    if (currentSession) {
      stopLocalTimer();
      $("new-session").disabled = true;
      $("create-session").disabled = true;
      $("toggle-timer").disabled = true;
      $("unlock-choice").disabled = true;
      $("update-session").disabled = true;
      setMessage("studio-message", "Ending the current adventure on every player's screen...");
      try {
        var result = await client.rpc("parent_end_adventure", {
          p_session_id: sessionId
        });
        if (result.error) throw result.error;
        if (!result.data || !result.data.ended ||
            !(result.data.ended_by_parent || result.data.completed_by_players)) {
          throw new Error("The server did not confirm the adventure ended.");
        }
        if (!currentSession || currentSession.id !== sessionId) {
          endingSession = false;
          if (currentSession) showSession(currentSession);
          $("new-session").disabled = false;
          $("create-session").disabled = false;
          return;
        }
      } catch (error) {
        endingSession = false;
        if (currentSession && currentSession.id === sessionId) {
          showSession(currentSession);
          tickLocalTimer();
        }
        $("new-session").disabled = false;
        $("create-session").disabled = false;
        setMessage("studio-message", "Couldn't end the current adventure: " + error.message);
        return;
      }
    }
    endingSession = false;
    childToken = "";
    childParticipants = [];
    participantStatuses = [];
    readinessError = "";
    $("participant-links").replaceChildren();
    delete $("participant-links").dataset.sessionId;
    currentSession = null;
    discussionSaveNotice = "";
    $("discussion-notes").classList.add("hidden");
    playersConfirmed = false;
    updateParticipantFields();
    choiceBusy = false;
    stopLocalTimer();
    timerAtZeroSync = false;
    $("active-adventure").classList.add("hidden");
    $("studio-workspace").classList.remove("has-session");
    $("studio").classList.remove("session-active");
    $("studio-settings").open = true;
    $("update-session").disabled = true;
    $("new-session").disabled = false;
    $("create-session").disabled = false;
    $("create-session").textContent = "✦  Create Linked Adventure";
    setMessage("studio-message", sessionId ?
      "The adventure has ended. Players will return to the code page when connected. Create a new session when you're ready." :
      "Create a new session when you're ready.", true);
  }

  async function authenticate(event) {
    event.preventDefault();
    if (authBusy || !client) return;
    authBusy = true;
    $("sign-in").disabled = true;
    $("auth-switch").disabled = true;
    setMessage("auth-message", "");
    var email = $("email").value.trim();
    var password = $("password").value;
    try {
      var firstName = $("first-name").value.trim();
      var lastName = $("last-name").value.trim();
      var mobileNumber = $("mobile-number").value.trim();
      if (authMode === "sign-up" && (!firstName || !lastName)) {
        throw new Error("Please enter your first and last name.");
      }
      var metadata = { first_name: firstName, last_name: lastName, display_name: firstName + " " + lastName };
      if (mobileNumber) metadata.phone = mobileNumber;
      var result = authMode === "sign-up" ?
        await client.auth.signUp({
          email: email,
          password: password,
          options: {
            emailRedirectTo: new URL(window.location.pathname, window.location.origin).href,
            data: metadata
          }
        }) :
        await client.auth.signInWithPassword({ email: email, password: password });
      if (result.error) throw result.error;
      if (authMode === "sign-up" && !result.data.session) {
        setAuthMode("sign-in");
        $("first-name").value = "";
        $("last-name").value = "";
        $("mobile-number").value = "";
        setMessage("auth-message", "If an account can be created, check your email for a confirmation link, then sign in.", true);
        return;
      }
      if (!result.data.session || !result.data.session.user) {
        throw new Error("No signed-in session was returned. Please try signing in.");
      }
      user = result.data.session.user;
      setAuthenticated(true);
      setMessage("auth-message", "");
      if (pollTimer === null) pollTimer = window.setInterval(pollSession, 3000);
    } catch (error) {
      setMessage("auth-message", error.message || "Couldn't connect to Supabase.");
    } finally {
      authBusy = false;
      $("sign-in").disabled = false;
      $("auth-switch").disabled = false;
    }
  }

  function setAuthMode(mode) {
    authMode = mode;
    var signingUp = authMode === "sign-up";
    $("auth-description").textContent = signingUp ?
      "Create an account to build and run your private collaborative adventures." :
      "Sign in to build and run your private collaborative adventures.";
    $("password").autocomplete = signingUp ? "new-password" : "current-password";
    $("password").value = "";
    $("signup-fields").classList.toggle("hidden", !signingUp);
    ["first-name", "last-name", "mobile-number"].forEach(function (id) {
      $(id).disabled = !signingUp;
    });
    $("sign-in").textContent = signingUp ? "Create account" : "Sign in";
    $("auth-switch").textContent = signingUp ? "Already have an account? Sign in" : "Create a Game Master account";
    setMessage("auth-message", "");
  }

  function switchAuthMode() {
    if (authBusy) return;
    setAuthMode(authMode === "sign-in" ? "sign-up" : "sign-in");
  }

  async function init() {
    try {
      client = window.StoryBridge.getClient();
      $("sign-in").disabled = false;
      $("auth-switch").disabled = false;
      $("auth-script-status").classList.add("hidden");
      var result = await client.auth.getSession();
      if (result.error) throw result.error;
      if (result.data.session) {
        user = result.data.session.user;
        setAuthenticated(true);
      }
      client.auth.onAuthStateChange(function (_event, session) {
        user = session ? session.user : null;
        setAuthenticated(Boolean(user));
        if (!user) {
          currentSession = null;
          childToken = "";
          playersConfirmed = false;
          updateParticipantFields();
          stopLocalTimer();
        } else if (pollTimer === null) {
          pollTimer = window.setInterval(pollSession, 3000);
        }
      });
      if (user && pollTimer === null) pollTimer = window.setInterval(pollSession, 3000);
    } catch (error) {
      setMessage("auth-message", error.message);
    }
  }

  $("auth-form").addEventListener("submit", authenticate);
  $("auth-switch").addEventListener("click", switchAuthMode);
  $("adventure-form").addEventListener("submit", createSession);
  $("update-session").addEventListener("click", updateAdventure);
  $("toggle-timer").addEventListener("click", toggleTimer);
  $("start-early").addEventListener("click", startEarly);
  $("unlock-choice").addEventListener("click", unlockNextChoice);
  $("new-session").addEventListener("click", startNewSession);
  $("reset-fields").addEventListener("click", function () {
    $("concept").value = "";
    if (!currentSession) {
      participantValues = [];
      playersConfirmed = false;
      updateParticipantFields();
    }
    previewDraft();
    setMessage("studio-message", "");
    window.StoryBridge.toast(currentSession ?
      "Story Concept cleared. The saved adventure is unchanged." :
      "Story Concept, player names, and illustration choices cleared.");
  });
  $("sign-out").addEventListener("click", async function () {
    if (signingOut) return;
    if (characterBusy) {
      setMessage("studio-message", "Wait for character setup to finish first.");
      return;
    }
    signingOut = true;
    if (currentSession) renderDiscussionNotes(currentSession);
    if (!await flushDiscussionNotes()) {
      signingOut = false;
      if (currentSession) renderDiscussionNotes(currentSession);
      setMessage("studio-message", "Save the discussion notes before signing out.");
      return;
    }
    try {
      var result = await client.auth.signOut();
      if (result.error) throw result.error;
      window.location.reload();
    } catch (error) {
      signingOut = false;
      if (currentSession) renderDiscussionNotes(currentSession);
      setMessage("studio-message", "Couldn't sign out: " + error.message);
    }
  });
  $("concept").addEventListener("input", function () {
    previewDraft();
  });
  $("discussion-note").addEventListener("input", queueDiscussionNote);
  $("retry-discussion-note").addEventListener("click", flushDiscussionNotes);
  window.addEventListener("beforeunload", function (event) {
    if (!discussionDrafts.size && !discussionSavePromise) return;
    event.preventDefault();
    event.returnValue = "";
  });
  $("story-tone").addEventListener("change", function () {
    previewDraft();
  });
  $("story-audience").addEventListener("change", function () {
    updateParticipantFields();
    previewDraft();
  });
  $("character-setup").addEventListener("change", updateParticipantFields);
  $("child-count-input").addEventListener("input", function () {
    playersConfirmed = false;
    updateParticipantFields();
  });
  $("player-mode").addEventListener("change", function () {
    playersConfirmed = false;
    updateParticipantFields();
  });
  $("confirm-players").addEventListener("click", confirmPlayers);
  $("edit-players").addEventListener("click", function () {
    playersConfirmed = false;
    updateParticipantFields();
    $("player-mode").focus();
  });
  $("chapter-count-input").addEventListener("input", updateDuration);
  $("challenge-count-input").addEventListener("input", previewDraft);
  $("challenge-source").addEventListener("change", previewDraft);
  $("teamwork-challenges").addEventListener("change", previewDraft);
  $("personalized-ending").addEventListener("change", previewDraft);
  $("gm-save-character").addEventListener("click", saveGameMasterCharacter);
  $("retry-character-generation").addEventListener("click", retryCharacterGeneration);
  $("suggest-twist").addEventListener("click", suggestStoryTwist);
  $("apply-twist").addEventListener("click", function () { setStoryTwist(twistCandidate); });
  $("dismiss-twist").addEventListener("click", function () {
    twistCandidate = "";
    twistStatus = "Suggestion dismissed.";
    renderStoryTwist();
  });
  $("remove-twist").addEventListener("click", function () { setStoryTwist(null); });
  $("replace-challenge").addEventListener("click", function () { manageChallenge("replace"); });
  $("skip-challenge").addEventListener("click", function () { manageChallenge("skip"); });
  $("preview-image").addEventListener("error", handleExampleImageError);
  if ($("preview-image").complete && !$("preview-image").naturalWidth) handleExampleImageError();
  updateParticipantFields();
  updateDuration();
  init();
}());
