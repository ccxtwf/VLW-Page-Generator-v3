import Song from "../models/Song.svelte";
import PlayLink from "../models/children/PlayLink.svelte";
import ExternalLink from "../models/children/ExternalLink.svelte";

import {
  VdbArtistCategory,
  VdbArtistRole,
  VdbPvService,
  VdbPvType,
  VdbSystemLanguage,
  VdbVocalSynthEngine,
  VdbWebLinkCategory,
  type FetchedVdbSongEntity,
} from "../../schemas/vocadb.d";

import {
  detonePinyin,
  parseDateAsUtc,
  renderAsCommaSeparatedList,
  renderTextAsHtmlTextContent,
  validateColour,
} from "../utils/utils";
import { processExternalLinkFromVocaDb, upgradeInsecureHttpLink } from "../utils/urlUtils";
import {
  convertArtistRole,
  convertPvService,
  getVdbPageId,
  getVocalistBasedOnVdbId,
} from "../utils/vdbUtils";
import { convertVdbCultureCode } from "../utils/vdbLangUtils";
import {
  generateLyricsSegment,
  getLanguageMetadata,
  truncateLyrics,
  type LanguageMetadata,
} from "../utils/lyricsUtils";

import { VOCADB_ENTRYPOINT } from "../../config";
import { MONTHS, PV_SERVICE_ABBREVIATIONS, defaultLyricsLicense } from "../../constants";
import { ExternalWebServiceError, VocaDBInvalidUrlError } from "./exceptions";

import {
  ENUM_CW_STATES,
  ENUM_AI_WARNING_TYPE,
  ENUM_IMAGE_EMBED_SOURCE_TYPE,
  ENUM_SONG_TYPE,
} from "../models/enums";
import type { IImageEmbed } from "../models/schema";

import {
  SongPageValidationErrorType,
  type ValidationBundledErrors,
  type ValidationError,
} from "../validationErrors/types";
import { getValidationError } from "../validationErrors/songs";

/**
 *
 * @param formData
 * @returns
 */
export function validate(formData: Song): ValidationBundledErrors<SongPageValidationErrorType> {
  const {
    aiCwState,
    aiWarningText1,
    aiWarningText2,
    cwState,
    cwText,
    songType,
    origTitle,
    languages = [],
    bgColour,
    fgColour,
    uploadDate,
    singers,
    producers,
    isAlbumOnly = false,
    isUnavailable = false,
    translator,
    isOfficialTranslation = false,
    lyrics,
    playLinks,
    license,
    customLicenseText,
  } = formData;

  const errors: ValidationError<SongPageValidationErrorType>[] = [];

  if (cwState !== ENUM_CW_STATES.noWarnings && !cwText) {
    errors.push(
      getValidationError(SongPageValidationErrorType.CONTENT_WARNING_HAS_NO_JUSTIFICATION),
    );
  }
  if (aiCwState !== ENUM_AI_WARNING_TYPE.none && !aiWarningText1) {
    errors.push(getValidationError(SongPageValidationErrorType.GEN_AI_HAS_NO_USAGE_ATTRIBUTION));
  }
  if (aiCwState !== ENUM_AI_WARNING_TYPE.none && !aiWarningText2) {
    errors.push(getValidationError(SongPageValidationErrorType.GEN_AI_HAS_NO_SOURCE));
  }

  if (!songType) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_SONG_TYPE_OPT_IS_SET));
  }

  if (languages.length === 0) {
    errors.push(getValidationError(SongPageValidationErrorType.LANGUAGE_IS_NOT_SELECTED));
  }

  if (!origTitle) {
    errors.push(getValidationError(SongPageValidationErrorType.SONG_TITLE_IS_NOT_SET));
  }

  if (!uploadDate || isNaN(uploadDate as unknown as number)) {
    errors.push(getValidationError(SongPageValidationErrorType.PUBLICATION_IS_NOT_SET));
  }

  if (!bgColour) {
    errors.push(getValidationError(SongPageValidationErrorType.BG_COLOR_IS_EMPTY));
  }
  if (!fgColour) {
    errors.push(getValidationError(SongPageValidationErrorType.FG_COLOR_IS_EMPTY));
  }
  if (!validateColour(bgColour)) {
    errors.push(getValidationError(SongPageValidationErrorType.BG_COLOR_IS_INVALID));
  }
  if (!validateColour(fgColour)) {
    errors.push(getValidationError(SongPageValidationErrorType.FG_COLOR_IS_INVALID));
  }

  if (!singers) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_SINGER_IS_LISTED));
  }
  if (!singers.match(/\[\[[^\]]*\]\]/gm) && !singers.match(/\{\{[Ss]inger\|[^}]*\}\}/gm)) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_SINGER_IN_MARKUP));
  }
  if (!producers) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_PRODUCER_IS_LISTED));
  } else {
    if (!producers.match(/\[\[[^\]]*\]\]/gm)) {
      errors.push(getValidationError(SongPageValidationErrorType.NO_PRODUCER_IN_MARKUP));
    }
  }

  if (!license) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_LICENSE_IS_SET));
  } else if (license === "custom" && !customLicenseText) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_CUSTOM_LICENSE_IS_SET));
  }

  if (!isUnavailable && !isAlbumOnly && playLinks.filter((l) => l.url).length === 0) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_PLAY_LINK));
  }

  const forgotViewCounts = playLinks
    .filter(
      (link) =>
        link.url && !link.isReprint && !link.isDeleted && PV_SERVICE_ABBREVIATIONS.has(link.site),
    )
    .some((link) => !link.viewCount);
  if (forgotViewCounts) {
    errors.push(getValidationError(SongPageValidationErrorType.NO_VIEW_COUNT));
  }

  const hasAvid = playLinks.some(
    (link) => link.url.match(/^https?:\/\/www\.bilibili\.com\/video\/(av\d+)/) !== null,
  );
  if (hasAvid) {
    errors.push(getValidationError(SongPageValidationErrorType.BILIBILI_HAS_AVID));
  }

  const langMetadata = getLanguageMetadata(languages);

  const hasNoOriginalLyrics = lyrics.every((lyric) => !lyric.original);
  if (hasNoOriginalLyrics) {
    errors.push(getValidationError(SongPageValidationErrorType.ORIGINAL_LYRICS_ARE_EMPTY));
  }

  const hasRomanization = lyrics.some((lyric) => lyric.romanized);
  if (langMetadata.needsRomanization && !hasRomanization) {
    errors.push(getValidationError(SongPageValidationErrorType.ROMANIZED_LYRICS_ARE_EMPTY));
  }

  const hasEnglishTranslation =
    langMetadata.needsTranslation && lyrics.some((lyric) => lyric.english);
  if (hasEnglishTranslation && !translator && !isOfficialTranslation) {
    errors.push(getValidationError(SongPageValidationErrorType.UNCREDITED_TRANSLATION));
  }

  const autoloadCategories = errors.some(({ autoloadCategories }) => autoloadCategories);
  const fatal = errors.some(({ fatal }) => fatal);
  return { errors, autoloadCategories, fatal };
}

/**
 *
 * @param formData
 * @returns
 */
export function generatePage(formData: Song): [string, string] {
  const {
    origTitle,
    romTitle,
    bgColour,
    fgColour,
    languages,
    isoLangCode,
    translator,
    isOfficialTranslation,
    categories,
    cwState,
  } = formData;

  const lyrics = formData.lyrics;
  const extLinks = formData.extLinks.filter(({ url }) => url);

  let lyricsSegment: string = "";
  let officialLinksWikitext: string = "";
  let unofficialLinksWikitext: string = "";
  let extLinksSegment: string = "";

  const langMetadata = getLanguageMetadata(languages);

  const { displayTitle, sort, unavailable, cw, infobox } = buildSongPageComponents(
    formData,
    langMetadata,
  );

  lyricsSegment = generateLyricsSegment(truncateLyrics(lyrics), {
    headers: langMetadata.headers,
    needsRomanization: langMetadata.needsRomanization,
    needsTranslation: langMetadata.needsTranslation,
    isoLangCode: isoLangCode || langMetadata.isoLangCode,
    translator,
    isOfficialTranslation,
    bgColour,
    fgColour,
    isNsfw: cwState === ENUM_CW_STATES.isNsfw,
  });

  unofficialLinksWikitext = extLinks
    .filter((link) => !link.isOfficial)
    .map((el) => "* " + el.getWikitext())
    .join("\n");
  officialLinksWikitext = extLinks
    .filter((link) => link.isOfficial)
    .map((el) => "* " + el.getWikitext())
    .join("\n");
  if (unofficialLinksWikitext !== "" || officialLinksWikitext !== "") {
    extLinksSegment = "==External Links==\n";
    extLinksSegment += officialLinksWikitext;
    extLinksSegment += officialLinksWikitext ? "\n" : "";
    extLinksSegment += unofficialLinksWikitext
      ? `===Unofficial===\n${unofficialLinksWikitext}\n\n`
      : "";
  }

  const output = `${displayTitle}${sort}${unavailable}${cw}
${infobox}

==Lyrics==
${lyricsSegment}

${extLinksSegment}${categories!.map((cat) => `[[Category:${cat}]]`).join("\n")}`.trim();

  let title = origTitle;
  if (title && langMetadata.needsRomanization && romTitle) {
    title += ` (${romTitle})`;
  }

  return [output, title];
}

/**
 *
 * @param param0
 * @returns
 */
export function autoloadCategories({ producers = "" }: Song): string[] {
  const res: string[] = [];

  const standardizeCategory = (base: string): string | null => {
    base = base.trim();
    if (!base) {
      return null;
    }
    if (base.match(/^:[Cc]ategory:(?:.*) songs list/)) {
      base = base.replace(/^:[Cc]ategory:\s*/, "");
    } else {
      base = `${base} songs list`;
    }
    return base;
  };

  /**
   * Match for the following:
   *   - [[wowaka]] (music, lyrics)
   *   - [[Hachi|Kenshi Yonezu]] (music, lyrics)
   */
  const producersInMarkup = producers.matchAll(
    /\[\[(?<base>[^|\n\]]*)\|?(?<cap>(?<=\|)[^|\n\]]*)?\]\]\s*(?:\((?<role>.*)\)|)/g,
  );
  for (let producer of producersInMarkup) {
    let { base = "", role = "" } = producer.groups || {};

    // Infer base producer category
    const prodCategoryTag = standardizeCategory(base);
    if (!prodCategoryTag) {
      continue;
    }

    // Infer subcategories if any
    const splitRoles = role.toLowerCase().split(/\s*,\s*/g);
    let matchedSubtags: Set<string> = new Set();
    for (let role of splitRoles) {
      if (!role || role === "music" || role === "compose" || role === "composition") {
        matchedSubtags = new Set();
        matchedSubtags.add("");
        break;
      }
      switch (role) {
        case "lyrics":
          matchedSubtags.add("/Lyrics");
          break;
        case "tuning":
          matchedSubtags.add("/Tuning");
          break;
        case "arrange":
        case "arrangement":
          matchedSubtags.add("/Arrangement");
          break;
        case "illust":
        case "illustration":
        case "pv":
        case "movie":
        case "video":
        case "animation":
          matchedSubtags.add("/Visuals");
          break;
        case "mix":
        case "master":
        case "mastering":
        case "instruments":
        case "other":
          matchedSubtags.add("/Other");
          break;
        default:
          matchedSubtags.add("");
          break;
      }
    }
    if (matchedSubtags.has("")) {
      res.push(`${prodCategoryTag}`);
      matchedSubtags.delete("");
    }
    for (let subtag of matchedSubtags) {
      res.push(`${prodCategoryTag}${subtag}`);
    }
  }

  return res;
}

/**
 *
 * @param url
 * @returns
 */
export async function fetchDataFromVocaDb(
  url: string,
): Promise<
  Pick<
    Song,
    | "origTitle"
    | "romTitle"
    | "engTitle"
    | "playLinks"
    | "extLinks"
    | "singers"
    | "producers"
    | "uploadDateRaw"
    | "images"
  >
> {
  const vdbPageId = getVdbPageId(url, "S");
  if (!vdbPageId) {
    throw new VocaDBInvalidUrlError();
  }

  let vdbUrl = `${VOCADB_ENTRYPOINT}api/songs/${vdbPageId}`;
  let params = new URLSearchParams({
    fields: "Artists,Names,PVs,WebLinks,CultureCodes",
    lang: "English",
    origin: import.meta.env.VITE_REFER_FROM_ORIGIN,
  });
  let res = await fetch(`${vdbUrl}?${params.toString()}`);
  if (!res.ok) {
    throw new ExternalWebServiceError();
  }
  const json: FetchedVdbSongEntity = await res.json();

  const origTitle = json.defaultName || "";
  const romTitle =
    (json.names || []).find(({ language }) => {
      return language === VdbSystemLanguage.rom;
    })?.value || "";
  const engTitle =
    (json.names || []).find(({ language }) => {
      return language === VdbSystemLanguage.eng;
    })?.value || "";

  const uploadDateRaw = json.publishDate ? parseDateAsUtc(json.publishDate) : "";

  const [languages, isoLangCode] = convertVdbCultureCode(json.cultureCodes || []);

  const images: IImageEmbed[] = [];
  const mainSingers: string[] = [];
  const minorSingers: string[] = [];
  const circles: string[] = [];
  const producers: { name: string; role: string }[] = [];
  const playLinks: PlayLink[] = [];
  const extLinks: ExternalLink[] = [
    new ExternalLink({
      url: `${VOCADB_ENTRYPOINT}S/${vdbPageId}`,
      description: "VocaDB",
      isOfficial: false,
      isInactive: false,
    }),
  ];

  const orderRolePriority = [
    "music",
    "lyrics",
    "arrangement",
    "mix",
    "mastering",
    "tuning",
    "instruments",
    "illustration",
    "PV",
    "encoding",
    "vocalist",
    "chorus",
    "publisher",
    "other",
  ];

  for (let artist of json.artists || []) {
    let addName: string = artist.name || "";
    const artistCategories = artist.categories.split(", ");
    if (
      // Is circle
      artistCategories.includes(VdbArtistCategory.circle) ||
      artistCategories.includes(VdbArtistCategory.label)
    ) {
      circles.push(addName);
      continue;
    }
    if (
      // Is singer
      artistCategories.includes(VdbArtistCategory.vocalist)
    ) {
      if (
        artist.artist &&
        (Object.values(VdbVocalSynthEngine) as string[]).includes(
          artist.artist?.artistType as string,
        )
      ) {
        // Try searching for the vocalist in the cache/SQLite db
        const r = await getVocalistBasedOnVdbId(artist.artist.id);
        if (r) {
          addName = `[[${r.category}]]`;
        }
      }
      if (artist.isSupport) {
        minorSingers.push(addName);
      } else {
        mainSingers.push(addName);
      }

      // Do not add the vocalist to the producers box if the vocalist only has one role, i.e. "Vocalist", listed
      if (artistCategories.length === 1) {
        continue;
      }
    }

    // Is producer
    const roles = (() => {
      const s = new Set<string>(
        artist.roles.split(", ").map((el) => convertArtistRole(el as VdbArtistRole) || "other"),
      );
      const vs = convertArtistRole(VdbArtistRole.vocalist)!;
      if (s.has(vs)) s.delete(vs);
      return [...s];
    })();
    roles.sort((a, b) => {
      let aIdx = orderRolePriority.findIndex((val) => val === a);
      let bIdx = orderRolePriority.findIndex((val) => val === b);
      return aIdx - bIdx;
    });
    producers.push({ name: addName, role: roles.join(", ") });
  }

  let producersString: string = "";
  if (circles.length > 0) {
    producersString += `'''${circles.join(", ")}''':\n`;
  }
  producersString += producers.map((el) => `${el.name} (${el.role})`).join("\n");

  let singersString: string = "";
  singersString += renderAsCommaSeparatedList(mainSingers);
  if (minorSingers.length > 0) {
    singersString += `\n<small>${renderAsCommaSeparatedList(minorSingers)}</small>`;
  }

  for (let pv of json.pvs || []) {
    const pvService = convertPvService(pv.service);
    const pvUrl = processExternalLinkFromVocaDb(pv.url || "");
    const isDeleted = pv.disabled;
    const isReprint = pv.pvType !== VdbPvType.original;
    if (!pvService) {
      extLinks.push(
        new ExternalLink({
          url: pvUrl,
          description: pv.service,
          isOfficial: !isReprint,
          isInactive: pv.disabled,
        }),
      );
    } else {
      playLinks.push(
        new PlayLink({
          site: pvService,
          url: pvUrl,
          isReprint,
          isAutogen: false,
          isDeleted,
          viewCount: "",
        }),
      );
    }
    if (!isReprint && !isDeleted) {
      switch (pv.service) {
        case VdbPvService.yt:
          if (pv.pvId && pv.thumbUrl) {
            images.push({
              type: ENUM_IMAGE_EMBED_SOURCE_TYPE.yt,
              src: `https://i.ytimg.com/vi/${pv.pvId}/maxresdefault.jpg`,
              alt: "YouTube thumbnail",
              "data-ytid": pv.pvId,
              "data-thumburl": pv.thumbUrl ? upgradeInsecureHttpLink(pv.thumbUrl) : null,
            });
          }
          break;
        case VdbPvService.bb:
          if (pv.thumbUrl) {
            const pvUrl = upgradeInsecureHttpLink(pv.thumbUrl);
            images.push({
              type: ENUM_IMAGE_EMBED_SOURCE_TYPE.bb,
              src: pvUrl,
              alt: "bilibili thumbnail",
              "data-thumburl": pvUrl,
            });
          }
          break;
        case VdbPvService.nnd:
          if (pv.thumbUrl) {
            const pvUrl = upgradeInsecureHttpLink(pv.thumbUrl);
            images.push({
              type: ENUM_IMAGE_EMBED_SOURCE_TYPE.nn,
              src: pvUrl + ".L",
              alt: "Niconico thumbnail",
              "data-thumburl": pvUrl,
            });
          }
          break;
        default:
          if (pv.thumbUrl)
            images.push({
              type: null,
              src: pv.thumbUrl,
              alt: `${pv.service} thumbnail`,
            });
          break;
      }
    }
  }

  for (let link of json.webLinks || []) {
    const url = processExternalLinkFromVocaDb(link.url || "");
    let description = link.description || "";
    if (description === "MikuWiki") {
      description = "Hatsune Miku Wiki";
    }
    const isOfficial =
      link.category === VdbWebLinkCategory.official ||
      link.category === VdbWebLinkCategory.commercial;
    extLinks.push(new ExternalLink({ url, description, isOfficial, isInactive: link.disabled }));
  }

  const formData = {
    aiCwState: ENUM_AI_WARNING_TYPE.none,
    aiWarningText1: "",
    aiWarningText2: "",
    cwState: ENUM_CW_STATES.noWarnings,
    cwText: "",
    hasEpilepsyWarning: false,
    languages,
    isoLangCode,
    origTitle,
    altChTitle: "",
    altChIsTraditional: true,
    romTitle,
    engTitle,
    titleIsOfficiallyTranslated: false,
    uploadDateRaw: uploadDateRaw,
    isAlbumOnly: false,
    isUnavailable: false,
    singers: singersString,
    producers: producersString,
    description: "",
    translator: "",
    isOfficialTranslation: false,
    categoriesRaw: "",
    playLinks,
    extLinks,
    images,
  };
  return formData;
}

export function buildSongPageComponents(
  {
    songType,
    aiCwState,
    aiWarningText1,
    aiWarningText2,
    cwState,
    cwText,
    hasEpilepsyWarning,
    origTitle,
    altChTitle,
    altChIsTraditional,
    romTitle,
    engTitle,
    titleIsOfficiallyTranslated,
    bgColour,
    fgColour,
    uploadDate,
    playLinks,
    singers,
    producers,
    description,
    license,
    customLicenseText,
    languages,
    isUnavailable,
    isAlbumOnly,
    isDemonstration,
  }: Song,
  langMetadata: LanguageMetadata,
): { displayTitle: string; sort: string; unavailable: string; cw: string; infobox: string } {
  let displayTitle: string = "";
  let sort: string = "";
  let unavailable: string = "";
  let cw: string = "";

  let titlesSegment: string = "";
  let languageSegment: string = languages.map(({ label }) => label).join(";");
  let dateSegment: string = "";

  let songLinksSegment: string = "";
  let viewCountsSegment: string = "";

  playLinks = playLinks.filter(({ url }) => url);

  if (langMetadata.needsRomanization && romTitle !== "") {
    sort = "{{sort}}";
    let sortkey = detonePinyin(romTitle);
    if (sortkey.match(/[^ -~]/)) {
      sort = `{{sort|${sortkey}}}`;
    }
  }

  cw = hasEpilepsyWarning ? "{{Epilepsy}}" : "";
  if (cwState !== ENUM_CW_STATES.noWarnings) {
    const tname = cwState === ENUM_CW_STATES.explicit ? "Explicit" : "Questionable";
    cw += `{{${tname}${cwText ? `|${cwText}` : ""}}}`;
  }
  if (aiCwState !== ENUM_AI_WARNING_TYPE.none) {
    cw += `{{AIusage|${aiWarningText1}|${aiWarningText2}${aiCwState === ENUM_AI_WARNING_TYPE.suspected ? "|unverified=1" : ""}}}`;
  }

  // const hasOfficiallyAvailablePlayLinks = playLinks.some(link => link.isOfficiallyAvailable);
  if (isUnavailable) {
    unavailable = "{{Unavailable}}";
  }

  if (origTitle.match(/_/g)) {
    displayTitle = `{{DISPLAYTITLE:${origTitle}${romTitle ? ` (${romTitle})` : ""}}}`;
  } else if (origTitle.match(/^[a-z]/)) {
    displayTitle = "{{Lowercase}}";
  }

  titlesSegment = `"'''${origTitle}'''"`;
  if (langMetadata.isChinese && altChTitle !== "") {
    titlesSegment += `<br />${altChIsTraditional ? "Traditional" : "Simplified"} Chinese: ${altChTitle}`;
  }
  if (langMetadata.needsRomanization && romTitle !== "") {
    titlesSegment += `<br />${langMetadata.headers[1]}: ${romTitle}`;
  }
  if (langMetadata.needsTranslation && engTitle !== "") {
    titlesSegment += `<br />${titleIsOfficiallyTranslated ? "Official " : ""}English: ${engTitle}`;
  }

  if (uploadDate) {
    dateSegment = `{{Date|${uploadDate!.getUTCFullYear()}|${
      MONTHS[uploadDate!.getUTCMonth()]
    }|${uploadDate!.getUTCDate()}}}`;
  } else {
    dateSegment = "{{DateUnknown}}";
  }

  if (playLinks.length === 0) {
    songLinksSegment = "N/A";
  } else {
    songLinksSegment = playLinks.map((playLink) => playLink.getPlayLinkWikitext()).join(" ");
  }
  const viewCounts = playLinks
    .filter((playLink) => !playLink.isReprint && PV_SERVICE_ABBREVIATIONS.has(playLink.site))
    .map((playLink) => ({
      vc: playLink.getFormattedViewCount(),
      abbr: PV_SERVICE_ABBREVIATIONS.get(playLink.site),
    }));
  if (viewCounts.length > 1) {
    viewCountsSegment = viewCounts.map((el) => `${el.vc} (${el.abbr})`).join(", ");
  } else {
    viewCountsSegment = viewCounts.map((el) => el.vc).join(", ");
  }
  if (!viewCountsSegment) {
    viewCountsSegment = "N/A";
  }

  const additionalInfo = `${(() => {
    switch (songType) {
      case ENUM_SONG_TYPE.original:
        return "";
      case ENUM_SONG_TYPE.cover:
        return "\n|cover = 1";
      case ENUM_SONG_TYPE.spinOff:
        return "\n|spinoff = 1";
      case ENUM_SONG_TYPE.mashup:
        return "\n|mashup = 1";
    }
  })()}${isAlbumOnly ? "\n|album-only = 1" : ""}${isDemonstration ? "\n|demo = 1" : ""}`;

  const licenseDisclosure = (() => {
    if (license === defaultLyricsLicense) {
      return "";
    }
    if (license === "custom") {
      return `\n|custom-license = ${customLicenseText}`;
    }
    return `\n|license = ${license}`;
  })();

  const infobox = `{{Infobox Song
|songtitle = ${titlesSegment}
|color = ${bgColour}; color:${fgColour}
|original upload date = ${dateSegment}
|singer = ${renderTextAsHtmlTextContent(singers)}
|producer = ${renderTextAsHtmlTextContent(producers)}
|#views = ${viewCountsSegment}
|link = ${songLinksSegment}${description ? `\n|description = ${renderTextAsHtmlTextContent(description)}` : ""}${additionalInfo}
|language = ${languageSegment}${licenseDisclosure}
}}`;

  return { displayTitle, sort, unavailable, cw, infobox };
}