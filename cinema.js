"use strict";
// Seuss Cinema plays a small, fixed programme of feature films whose files are
// published by the Internet Archive. Nothing here depends on a third-party
// streaming API or player: the browser talks to archive.org directly, so there
// is no "streaming server" handshake that can fail independently of the film.
(() => {
  const FILMS = [
    {
      id: "his_girl_friday", file: "his_girl_friday_512kb.mp4", title: "His Girl Friday", year: 1940, minutes: 92, genre: "Comedy",
      blurb: "A newspaper editor tries to stop his ex-wife from remarrying by dangling one last scoop in front of her."
    },
    {
      id: "house_on_haunted_hill_ipod", file: "house_on_haunted_hill_512kb.mp4", title: "House on Haunted Hill", year: 1959, minutes: 75, genre: "Horror",
      blurb: "A millionaire offers five strangers ten thousand dollars each to spend one night in a very haunted house."
    },
    {
      id: "TheStranger_0", file: "The_Stranger_512kb.mp4", title: "The Stranger", year: 1946, minutes: 95, genre: "Noir",
      blurb: "A war-crimes investigator follows a Nazi fugitive to a quiet Connecticut town, where a new life hides an old crime."
    },
    {
      id: "suddenly", file: "suddenly_512kb.mp4", title: "Suddenly", year: 1954, minutes: 75, genre: "Thriller",
      blurb: "A hitman and his crew seize a family's home to set up a rifle shot at the President of the United States."
    },
    {
      id: "my_favorite_brunette", file: "my_favorite_brunette_512kb.mp4", title: "My Favorite Brunette", year: 1947, minutes: 87, genre: "Comedy",
      blurb: "A baby photographer who dreams of being a private eye stumbles into a real kidnapping plot and a real femme fatale."
    },
    {
      id: "ThePhantomoftheOpera", file: "Phantom_of_the_Opera_512kb.mp4", title: "The Phantom of the Opera", year: 1925, minutes: 93, genre: "Horror",
      blurb: "A disfigured composer haunts the Paris Opera and fixates on a young singer in this silent-era classic."
    },
    {
      id: "JungleBook", file: "Jungle_Book_512kb.mp4", title: "Jungle Book", year: 1942, minutes: 108, genre: "Adventure",
      blurb: "Mowgli, raised by wolves, returns to the village of men while Shere Khan waits in the jungle. A Technicolor adventure."
    },
    {
      id: "gullivers_travels1939", file: "gullivers_travels1939_512kb.mp4", title: "Gulliver's Travels", year: 1939, minutes: 76, genre: "Animation",
      blurb: "The animated retelling of Swift's voyager, shipwrecked among the tiny Lilliputians and their very large war."
    },
    {
      id: "mclintok_widescreen", file: "McLintock_512kb.mp4", title: "McLintock!", year: 1963, minutes: 127, genre: "Western",
      blurb: "A cattle baron's estranged wife returns to town for a divorce, and the sparks fly in every direction."
    },
    {
      id: "dressed_to_kill", file: "dressed_to_kill_512kb.mp4", title: "Dressed to Kill", year: 1946, minutes: 76, genre: "Mystery",
      blurb: "Sherlock Holmes follows three stolen music boxes to a murderer who is playing a much larger game."
    },
    {
      id: "utopia", file: "Utopia_512kb.mp4", title: "Utopia", year: 1951, minutes: 93, genre: "Comedy",
      blurb: "Laurel and Hardy inherit a yacht and a small island nation, then discover that paradise comes with a government."
    },
    {
      id: "charlie_chaplin_film_fest", file: "charlie_chaplin_film_fest_512kb.mp4", title: "Charlie Chaplin Festival", year: 1938, minutes: 65, genre: "Comedy",
      blurb: "Four Chaplin shorts collected together: The Adventurer, The Cure, Easy Street and The Immigrant."
    },
    {
      id: "The_Pied_Piper_of_Hamelin", file: "pied_512kb.mp4", title: "The Pied Piper of Hamelin", year: 1957, minutes: 90, genre: "Musical",
      blurb: "A musical retelling of the rat-catcher's bargain with a town that refuses to pay what it promised."
    },
    {
      id: "20000LeaguesUndertheSea", file: "20000_Leagues_Under_the_Sea_512kb.mp4", title: "20,000 Leagues Under the Sea", year: 1916, minutes: 105, genre: "Adventure",
      blurb: "A silent adaptation of Jules Verne's undersea voyage, with pioneering underwater photography and a very real Nautilus."
    }
  ];

  const video = document.getElementById("cinemaVideo");
  const cover = document.getElementById("cinemaScreenCover");
  const message = document.getElementById("cinemaScreenMessage");
  const status = document.getElementById("cinemaStatus");
  const title = document.getElementById("nowTitle");
  const blurb = document.getElementById("nowBlurb");
  const meta = document.getElementById("nowMeta");
  const playButtons = [document.getElementById("cinemaPlay"), document.getElementById("cinemaPlayButton")].filter(Boolean);
  const retry = document.getElementById("cinemaRetry");
  const grid = document.getElementById("cinemaGrid");
  const count = document.getElementById("cinemaCount");
  let selected = FILMS[0];
  let loadedId = "";

  const posterUrl = film => "https://archive.org/services/img/" + encodeURIComponent(film.id);
  const streamUrl = film => "https://archive.org/download/" + encodeURIComponent(film.id) + "/" + encodeURIComponent(film.file);
  const runtimeLabel = film => film.minutes + " min";

  function setCover(show) {
    cover.hidden = !show;
  }

  function clearMessage() {
    message.hidden = true;
    message.textContent = "";
  }

  function showMessage(text) {
    message.hidden = false;
    message.textContent = text;
  }

  function filmCard(film) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "film-card";
    card.dataset.filmId = film.id;
    card.setAttribute("aria-pressed", String(film.id === selected.id));
    card.setAttribute("aria-label", "Play " + film.title + ", " + film.year);

    const art = document.createElement("span");
    art.className = "film-art";
    const fallback = document.createElement("span");
    fallback.className = "film-art-fallback";
    fallback.textContent = film.title;
    fallback.setAttribute("aria-hidden", "true");
    art.appendChild(fallback);
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.src = posterUrl(film);
    image.addEventListener("error", () => image.remove(), { once: true });
    art.appendChild(image);

    const body = document.createElement("span");
    body.className = "film-card-body";
    const name = document.createElement("b");
    name.textContent = film.title;
    const details = document.createElement("span");
    details.textContent = film.year + " · " + runtimeLabel(film) + " · " + film.genre;
    body.append(name, details);

    card.append(art, body);
    card.addEventListener("click", () => {
      selectFilm(film, true);
      card.focus({ preventScroll: true });
    });
    return card;
  }

  function renderGrid() {
    grid.replaceChildren(...FILMS.map(filmCard));
    count.textContent = FILMS.length + " features";
  }

  function setActiveCard(film) {
    for (const card of grid.querySelectorAll(".film-card")) {
      card.setAttribute("aria-pressed", String(card.dataset.filmId === film.id));
    }
  }

  function describeFilm(film) {
    title.textContent = film.title;
    blurb.textContent = film.blurb;
    meta.textContent = film.year + "  •  " + runtimeLabel(film) + "  •  " + film.genre;
    video.poster = posterUrl(film);
    status.textContent = "SELECTED";
    clearMessage();
    retry.hidden = true;
    setCover(true);
    setActiveCard(film);
  }

  function selectFilm(film, autoplay) {
    selected = film;
    describeFilm(film);
    if (autoplay) startFilm();
  }

  function startFilm() {
    if (!selected) return;
    clearMessage();
    retry.hidden = true;
    setCover(false);
    status.textContent = "OPENING THE PROJECTOR…";
    loadedId = selected.id;
    video.src = streamUrl(selected);
    video.load();
    const attempt = video.play();
    if (attempt && typeof attempt.catch === "function") {
      attempt.catch(() => {
        if (loadedId === selected.id) status.textContent = "READY TO PLAY";
      });
    }
  }

  function playOrStart() {
    if (!selected) return;
    if (loadedId !== selected.id) {
      startFilm();
      return;
    }
    clearMessage();
    setCover(false);
    const attempt = video.play();
    if (attempt && typeof attempt.catch === "function") {
      attempt.catch(() => { status.textContent = "READY TO PLAY"; });
    }
  }

  video.addEventListener("playing", () => {
    setCover(false);
    clearMessage();
    status.textContent = "NOW SHOWING";
  });

  video.addEventListener("waiting", () => {
    if (loadedId) status.textContent = "BUFFERING…";
  });

  video.addEventListener("pause", () => {
    if (video.ended) return;
    if (loadedId && video.currentTime > 0) status.textContent = "PAUSED";
  });

  video.addEventListener("ended", () => {
    status.textContent = "THE END";
  });

  video.addEventListener("error", () => {
    if (!loadedId) return;
    setCover(false);
    status.textContent = "PROJECTION PROBLEM";
    showMessage("This film could not be loaded from the Internet Archive. Try again, or choose another film from the programme.");
    retry.hidden = false;
  });

  for (const button of playButtons) button.addEventListener("click", playOrStart);
  retry.addEventListener("click", startFilm);

  renderGrid();
  describeFilm(FILMS[0]);
})();
