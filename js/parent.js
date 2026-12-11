(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var client = null;
  var user = null;
  var currentSession = null;
  var childToken = "";
  var childParticipants = [];
  var pollTimer = null;
  var localTimer = null;
  var lastTimerSync = 0;
  var choiceBusy = false;
  var endingSession = false;
  var timerAtZeroSync = false;
  var maximumChapterCount = Math.floor(Number.MAX_SAFE_INTEGER / 180);
  var maximumParticipants = 20;
  var participantValues = [{ name: "", gender: "girl" }];

  function updateParticipantFields() {
    var multiple = $("player-mode").value === "multiple";
    var locked = Boolean(currentSession);
    $("child-count-field").classList.toggle("hidden", !multiple);
    $("child-count-input").disabled = locked || !multiple;
    $("child-count-input").required = multiple;
    $("player-mode").disabled = locked;
    renderParticipantNameFields(locked);
  }

  function renderParticipantNameFields(locked) {
    var container = $("participant-name-inputs");
    var count = $("player-mode").value === "single" ? 1 : Number($("child-count-input").value);
    container.replaceChildren();
    container.classList.toggle("participant-list-scrollable", Number.isSafeInteger(count) && count > 6);
    $("participant-names-note").textContent = currentSession ?
      "Player names, illustration choices, and links are set for this adventure. Start a new session to change them." :
      count === 1 ? "Enter a name and choose how the child should appear in illustrations." :
      "Enter a unique name and choose boy or girl for each child's illustrations.";
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumParticipants) return;
    while (participantValues.length < count) participantValues.push({ name: "", gender: "girl" });

    for (var index = 0; index < count; index += 1) {
      var row = document.createElement("div");
      row.className = "field-grid participant-entry";
      var nameField = document.createElement("div");
      var nameLabel = document.createElement("label");
      nameLabel.className = "field-label";
      nameLabel.htmlFor = "participant-name-" + index;
      nameLabel.textContent = count === 1 ? "Name for the story" : "Child " + (index + 1) + " name";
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
      genderLabel.textContent = count === 1 ? "Illustrate as" : "Illustrate Child " + (index + 1) + " as";
      var genderSelect = document.createElement("select");
      genderSelect.id = "participant-gender-" + index;
      [["girl", "Girl"], ["boy", "Boy"]].forEach(function (option) {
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
      throw new Error("Choose a whole number of children between 1 and " + maximumParticipants + ".");
    }
    var participants = [];
    var normalizedNames = new Set();
    for (var index = 0; index < count; index += 1) {
      var input = $("participant-name-" + index);
      var name = input ? input.value.trim() : "";
      if (!name || name.length > 24) {
        throw new Error("Enter a name of 1 to 24 characters for every child.");
      }
      var normalizedName = name.toLocaleLowerCase();
      if (normalizedNames.has(normalizedName)) {
        throw new Error("Each child needs a different name so their private links are easy to tell apart.");
      }
      normalizedNames.add(normalizedName);
      var gender = $("participant-gender-" + index).value;
      if (gender !== "girl" && gender !== "boy") {
        throw new Error("Choose boy or girl for every child's illustrations.");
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

  function updateDuration() {
    var count = Number($("chapter-count-input").value);
    if (!Number.isSafeInteger(count) || count < 1 || count > maximumChapterCount) {
      $("duration-title").textContent = "Choose a valid chapter count";
      $("duration-detail").textContent = "Use a positive whole number.";
      $("duration-total").textContent = "";
      return;
    }
    var minutes = count * 3;
    $("duration-title").textContent = "A " + minutes + "-minute Adventure";
    $("duration-detail").textContent = count + " story moments, each with three active minutes.";
    $("duration-total").textContent = "~" + minutes + " min";
  }

  function setMessage(id, message, success) {
    var element = $(id);
    element.textContent = message || "";
    element.classList.toggle("success", Boolean(success));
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
      tone: $("story-tone").value,
      chapter_count: count,
      participant_count: participantCount === undefined ? participants.length : participantCount,
      chapter: 0,
      last_choice_index: null,
      started: false,
      paused: true,
      remaining_seconds: count * 180,
      choice_override: false,
      timer_updated_at: null,
      ended: false,
      ended_by_parent: false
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
        tone: values.tone,
        chapter_count: values.chapter_count
      }
    });
    if (result.error) {
      throw new Error("AI story generation failed: " + await edgeErrorMessage(result.error));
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
        throw new Error("Old illustrations couldn't be removed: " + await edgeErrorMessage(result.error));
      }
    }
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

  function previewDraft() {
    if (!currentSession) return;
    var firstNameInput = $("participant-name-0");
    var firstGenderInput = $("participant-gender-0");
    var firstName = firstNameInput ? firstNameInput.value.trim() : "";
    var draft = Object.assign({}, currentSession, {
      hero: firstName || "Young hero",
      hero_gender: firstGenderInput ? firstGenderInput.value : currentSession.hero_gender,
      concept: $("concept").value.trim() || window.StoryBridge.defaultConcept,
      tone: $("story-tone").value
    });
    var changed = draft.hero !== currentSession.hero || draft.concept !== currentSession.concept ||
      draft.hero_gender !== currentSession.hero_gender || draft.tone !== currentSession.tone;
    if (changed) {
      draft.generated_story = null;
      draft.isDraft = true;
      $("preview-generation-note").textContent = "Draft preview. Select Update Story to generate the revised AI adventure.";
    } else {
      $("preview-generation-note").textContent = "";
    }
    $("preview-generation-note").classList.toggle("hidden", !changed);
    showPreview(draft);
  }

  function showPreview(story) {
    var count = window.StoryBridge.chapterCount(story);
    var index = Math.max(0, Math.min(count - 1, Number(story.chapter) || 0));
    var scene = window.StoryBridge.sceneForChapter(story, index);
    window.StoryBridge.showChapterImage($("preview-image"), story, index);
    $("preview-emoji").textContent = scene.emoji;
    $("preview-label").textContent = window.StoryBridge.chapterName(story, index).toUpperCase();
    $("preview-step").textContent = "CHAPTER " + (index + 1) + " OF " + count;
    $("preview-title").textContent = window.StoryBridge.chapterTitle(story, index);
    $("preview-copy").textContent = window.StoryBridge.sceneText(story);
    $("preview-activity").textContent = window.StoryBridge.chapterActivity(story);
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
      button.disabled = choiceBusy || story.isDraft || !window.StoryBridge.canChoose(story);
      button.addEventListener("click", function () { selectPreviewChoice(choiceIndex); });
      $("preview-choices").appendChild(button);
    });
    updatePreviewGuidance(story);
  }

  function participantNameForSlot(slot) {
    var participant = childParticipants.find(function (item) { return item.slot === slot; });
    return participant ? participant.label : "Child " + (slot + 1);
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
      story.isDraft ? "Update Story to save this draft before making choices." :
      turnMessage;
    $("preview-choices").querySelectorAll("button").forEach(function (button) {
      button.disabled = choiceBusy || timerAtZeroSync || story.isDraft || !previewOwnsTurn;
    });
  }

  function renderParticipantLinks(sessionId) {
    var container = $("participant-links");
    if (container.dataset.sessionId === sessionId) return;
    container.dataset.sessionId = sessionId;
    container.replaceChildren();
    childParticipants.forEach(function (participant) {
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
      container.appendChild(row);
    });
  }

  function showSession(story) {
    currentSession = story;
    updateParticipantFields();
    $("session-controls").classList.remove("hidden");
    $("update-session").disabled = false;
    $("create-session").textContent = "✦  Create Another Linked Adventure";
    renderParticipantLinks(story.id);
    var turnLabel = Number(story.participant_count) > 1 && !story.ended &&
      Number(story.chapter) < window.StoryBridge.chapterCount(story) - 1 ?
      " · " + participantNameForSlot(window.StoryBridge.activeTurnSlot(story)) + "'s turn" : "";
    $("session-status").textContent = (story.ended ?
      (story.ended_by_parent ? "Ended by parent" : "Adventure complete") :
      story.started ? (story.paused ? "Adventure paused" : "Adventure in progress") : "Ready to begin") + turnLabel;
    $("parent-clock").textContent = window.StoryBridge.formatTime(story.remaining_seconds);
    $("toggle-timer").textContent = story.ended ?
      (story.ended_by_parent ? "Adventure ended" : "Adventure complete") :
      story.paused ? (story.started ? "Resume timer" : "Start timer") : "Pause timer";
    $("toggle-timer").disabled = Boolean(story.ended || timerAtZeroSync);
    $("update-session").disabled = Boolean(story.ended_by_parent);
    $("unlock-choice").textContent = story.choice_override ? "Choice Unlocked" : "Unlock Next Choice";
    $("unlock-choice").title = story.started ?
      "Unlock this choice once; the next choice will be due after another three active minutes." :
      "Start the timer before unlocking an early choice.";
    $("unlock-choice").disabled = Boolean(!story.started || story.ended ||
      Number(story.chapter) >= window.StoryBridge.chapterCount(story) - 1 ||
      story.choice_override || timerAtZeroSync || window.StoryBridge.canChoose(story));
    $("preview-generation-note").textContent = "";
    $("preview-generation-note").classList.add("hidden");
    showPreview(story);
  }

  function stopLocalTimer() {
    if (localTimer !== null) {
      window.clearInterval(localTimer);
      localTimer = null;
    }
  }

  function tickLocalTimer() {
    stopLocalTimer();
    if (!currentSession || currentSession.paused || currentSession.ended) return;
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

  async function saveTimer() {
    if (!currentSession) return false;
    if (!childToken) {
      setMessage("studio-message", "Timer sync failed: create a fresh linked adventure to continue this session.");
      return false;
    }
    lastTimerSync = Date.now();
    var sessionId = currentSession.id;
    var result;
    try {
      result = await client.rpc("set_child_timer", {
        p_token: childToken,
        p_remaining_seconds: currentSession.remaining_seconds,
        p_paused: currentSession.paused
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
    if (!currentSession || document.hidden || endingSession) return;
    var sessionId = currentSession.id;
    var result;
    try {
      result = await client.from("adventure_sessions").select("*").eq("id", currentSession.id).maybeSingle();
    } catch (error) {
      setMessage("studio-message", "Couldn't refresh session: " + error.message);
      return;
    }
    if (result.error) {
      setMessage("studio-message", "Couldn't refresh session: " + result.error.message);
      return;
    }
    if (endingSession || !currentSession || currentSession.id !== sessionId) return;
    if (!result.data) return;
    var previousSession = currentSession;
    var timerModeChanged = result.data.paused !== previousSession.paused ||
      result.data.started !== previousSession.started;
    var sessionEnded = result.data.ended !== previousSession.ended;
    var localRemaining = previousSession.remaining_seconds;
    currentSession = result.data;
    if (!timerModeChanged && !currentSession.paused && !currentSession.ended) {
      currentSession.remaining_seconds = Math.min(localRemaining, currentSession.remaining_seconds);
    }
    showSession(currentSession);
    if (timerModeChanged || sessionEnded) tickLocalTimer();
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
    try {
      result = await client.functions.invoke("story-ai", {
        body: { action: "advance", token: childToken, choice_index: choiceIndex }
      });
    } catch (error) {
      choiceBusy = false;
      if (!currentSession || currentSession.id !== sessionId || endingSession) return;
      showSession(currentSession);
      setMessage("studio-message", "Couldn't save that choice: " + error.message);
      return;
    }
    if (!currentSession || currentSession.id !== sessionId || endingSession) {
      choiceBusy = false;
      return;
    }
    if (result.error) {
      var errorMessage = await edgeErrorMessage(result.error);
      choiceBusy = false;
      if (!currentSession || currentSession.id !== sessionId || endingSession) return;
      showSession(currentSession);
      setMessage("studio-message", "Couldn't generate the next story moment: " + errorMessage);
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
    if (endingSession) return;
    setMessage("studio-message", "");
    $("create-session").disabled = true;
    $("create-session").textContent = "✦  Generating AI Adventure...";
    var generatedStory = null;
    var sessionId = "";
    try {
      var values = storyValues();
      sessionId = window.StoryBridge.makeUuid();
      setMessage("studio-message", "Creating your first story moment and illustration with AI. This may take a minute.");
      generatedStory = await generateStory(values, sessionId);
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
        tone: values.tone,
        chapter_count: values.chapter_count,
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
      childToken = childParticipants[0].token;
      showSession(participantSetup.data);
      stopLocalTimer();
      setMessage("studio-message", "Your " + values.chapter_count + "-chapter adventure is ready. Share each child their private link.", true);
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
    if (!currentSession || currentSession.ended_by_parent || endingSession) return;
    setMessage("studio-message", "");
    $("update-session").disabled = true;
    var sessionId = currentSession.id;
    var values;
    var previousImagePaths = imagePaths(currentSession.generated_story);
    try {
      var savedParticipants = childParticipants.map(function (participant) {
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
      showSession(result.data);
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
      $("update-session").disabled = !currentSession || currentSession.ended_by_parent;
    }
  }

  async function toggleTimer() {
    if (!currentSession || currentSession.ended || endingSession || timerAtZeroSync) return;
    currentSession.started = true;
    currentSession.paused = !currentSession.paused;
    showSession(currentSession);
    tickLocalTimer();
    await saveTimer();
  }

  async function unlockNextChoice() {
    if (!currentSession || !currentSession.started || currentSession.ended || endingSession ||
        Number(currentSession.chapter) >= window.StoryBridge.chapterCount(currentSession) - 1 ||
        currentSession.choice_override || timerAtZeroSync || window.StoryBridge.canChoose(currentSession)) return;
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
    var sessionId = currentSession && currentSession.id;
    if (currentSession && !currentSession.ended) {
      endingSession = true;
      stopLocalTimer();
      $("new-session").disabled = true;
      $("create-session").disabled = true;
      $("toggle-timer").disabled = true;
      $("unlock-choice").disabled = true;
      $("update-session").disabled = true;
      setMessage("studio-message", "Ending the current adventure on your child's screen...");
      try {
        var result = await client.rpc("parent_end_adventure", {
          p_session_id: sessionId
        });
        if (result.error) throw result.error;
        if (!result.data) throw new Error("The server returned no updated adventure.");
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
      endingSession = false;
    }
    childToken = "";
    childParticipants = [];
    $("participant-links").replaceChildren();
    delete $("participant-links").dataset.sessionId;
    currentSession = null;
    updateParticipantFields();
    choiceBusy = false;
    stopLocalTimer();
    timerAtZeroSync = false;
    $("session-controls").classList.add("hidden");
    $("update-session").disabled = true;
    $("new-session").disabled = false;
    $("create-session").disabled = false;
    $("create-session").textContent = "✦  Create Linked Adventure";
    setMessage("studio-message", sessionId ?
      "The current adventure has ended on your child's screen. Create a new session when you're ready." :
      "Create a new session when you're ready.", true);
  }

  async function authenticate(event) {
    event.preventDefault();
    setMessage("auth-message", "");
    var email = $("email").value.trim();
    var password = $("password").value;
    var result;
    try {
      result = await client.auth.signInWithPassword({ email: email, password: password });
    } catch (error) {
      setMessage("auth-message", error.message || "Couldn't connect to Supabase.");
      return;
    }
    if (result.error) {
      setMessage("auth-message", result.error.message);
      return;
    }
    user = result.data.user;
    setAuthenticated(true);
    setMessage("auth-message", "");
    if (pollTimer === null) pollTimer = window.setInterval(pollSession, 3000);
  }

  async function init() {
    try {
      client = window.StoryBridge.getClient();
      $("sign-in").disabled = false;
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
  $("adventure-form").addEventListener("submit", createSession);
  $("update-session").addEventListener("click", updateAdventure);
  $("toggle-timer").addEventListener("click", toggleTimer);
  $("unlock-choice").addEventListener("click", unlockNextChoice);
  $("new-session").addEventListener("click", startNewSession);
  $("reset-fields").addEventListener("click", function () {
    $("concept").value = "";
    if (!currentSession) {
      participantValues = [];
      updateParticipantFields();
    }
    previewDraft();
    setMessage("studio-message", "");
    window.StoryBridge.toast(currentSession ?
      "Story Concept cleared. The saved adventure is unchanged." :
      "Story Concept, player names, and illustration choices cleared.");
  });
  $("sign-out").addEventListener("click", async function () {
    var result = await client.auth.signOut();
    if (result.error) setMessage("auth-message", result.error.message);
    else window.location.reload();
  });
  $("concept").addEventListener("input", function () {
    previewDraft();
  });
  $("story-tone").addEventListener("change", function () {
    previewDraft();
  });
  $("player-mode").addEventListener("change", updateParticipantFields);
  $("child-count-input").addEventListener("input", updateParticipantFields);
  $("chapter-count-input").addEventListener("input", updateDuration);
  updateParticipantFields();
  updateDuration();
  init();
}());
