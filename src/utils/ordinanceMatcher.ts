import { LegalRow, StoredDafaSummaryRecord } from '../types';
import { canonicalPdfKey } from './urlUtils';
import { buildDafaSummaryDocId } from './summaryDocIds';
import { isDirtyOrIncompleteDafaRecord } from './summarySanitizer';

export interface OrdinanceMatchInfo {
  ordinancePdfName: string;
  ordinancePdfPath: string;
  amendedActName: string;
  amendmentTitle: string;
  summaryText: string;
  page: string;
}

export interface OrdinanceSectionAmendment {
  id: string;
  targetActKey: string;
  /** Canonical ASCII digits + Nepali suffix (e.g. '52ख', '52ग', '52ग1', '12', '8क', '32ख', '42', '3ख', 'word_replace') */
  targetSectionNum: string;
  /** For 'insert_after' sections that do not yet exist in the original Act PDF, anchor strikethrough/insert card next to this existing section */
  anchorAfterSection?: string;
  displaySectionLabel: string;
  ordinancePdfName: string;
  ordinancePdfPath: string;
  ordinancePage: string;
  ordinanceRefLabel: string;
  actionType: 'replace' | 'insert_after' | 'amend' | 'delete' | 'word_replace';
  shortOverlayText: string;
  fullAmendmentText: string;
  /** Distinctive Nepali words present near the heading line in original Act PDF (handles PDF CMap glyph quirks like ५२ि for ५२ख) */
  matchTerms?: string[];
}

const ORD_01_NAME = 'केही नेपाल ऐन संशोधन गर्ने अध्यादेश, २०८३-०१-२०.pdf';
const ORD_01_PATH =
  'pdfs/३. अध्यादेश/३.१. केहि नेपाल ऐन सम्बन्धि अध्यादेश/केही नेपाल ऐन संशोधन गर्ने अध्यादेश, २०८३-०१-२०.pdf';

const ORD_VAN_NAME = 'वन सम्बन्धी केही नेपाल ऐनलाई संशोधन गर्ने अध्यादेश, २०८३-०६-२७.pdf';
const ORD_VAN_PATH =
  'pdfs/३. अध्यादेश/३.२. वन सम्बन्धि अध्यादेश/वन सम्बन्धी केही नेपाल ऐनलाई संशोधन गर्ने अध्यादेश, २०८३-०६-२७.pdf';

const ORD_BHUMI_NAME = 'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश, २०८३-०६-२७.pdf';
const ORD_BHUMI_PATH =
  'pdfs/३. अध्यादेश/३.३. भुमि सम्बन्धि अध्यादेश/भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश, २०८३-०६-२७.pdf';

type ActKey =
  | 'bhumi_ain_2021'
  | 'malpot_ain_2034'
  | 'jagga_napjanch_ain_2019'
  | 'guthi_sansthan_ain_2033'
  | 'bhuupayog_ain_2076'
  | 'van_ain_2076'
  | 'rashtriya_nikunja_ain_2029'
  | 'nizamati_sewa_ain_2049';

function detectTargetActKey(targetPdfName: string, targetPdfPath?: string): ActKey | null {
  const combined = canonicalPdfKey(`${targetPdfName || ''} ${targetPdfPath || ''}`);
  // Exclude ordinances and rules/regulations/directives unless matching an Act
  if (combined.includes('अध्यादेश')) return null;
  if (combined.includes('नियमावली') || combined.includes('नियमहरू') || combined.includes('नियमहरु') || combined.includes('निर्देशिका') || combined.includes('कार्यविधि') || combined.includes('मापदण्ड')) {
    return null;
  }

  if ((combined.includes('भूमि') || combined.includes('भुमि')) && combined.includes('२०२१')) {
    return 'bhumi_ain_2021';
  }
  if (combined.includes('मालपोत') && combined.includes('२०३४')) {
    return 'malpot_ain_2034';
  }
  if ((combined.includes('नापजाँच') || combined.includes('नापजाच')) && combined.includes('२०१९')) {
    return 'jagga_napjanch_ain_2019';
  }
  if (combined.includes('गुठी') && combined.includes('२०३३')) {
    return 'guthi_sansthan_ain_2033';
  }
  if (combined.includes('भूउपयोग') && combined.includes('२०७६')) {
    return 'bhuupayog_ain_2076';
  }
  if (combined.includes('वनऐन') || (combined.includes('वन') && combined.includes('२०७६') && !combined.includes('निकुञ्ज'))) {
    return 'van_ain_2076';
  }
  if (combined.includes('निकुञ्ज') || combined.includes('वन्यजन्तु')) {
    return 'rashtriya_nikunja_ain_2029';
  }
  if (combined.includes('निजामती') && combined.includes('२०४९')) {
    return 'nizamati_sewa_ain_2049';
  }
  return null;
}

const STATIC_ACT_AMENDMENTS: Record<ActKey, OrdinanceSectionAmendment[]> = {
  bhumi_ain_2021: [
    {
      id: 'bhumi-12-kh1',
      targetActKey: 'भूमि सम्बन्धी ऐन, २०२१',
      targetSectionNum: '12',
      displaySectionLabel: 'दफा १२ (ख१)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '२',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ३(१)',
      actionType: 'amend',
      matchTerms: ['अधिकतम', 'हदबन्दी', 'स्वामित्व'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा १२ख१): नेपाल सरकारको ५०% भन्दा बढी शेयर स्वामित्व भएको सार्वजनिक संस्थाको जग्गाका हकमा मन्त्रिपरिषद्ले निर्णय गरेबमोजिम हुने।',
      fullAmendmentText:
        'दफा १२ को खण्ड (ख१) मा प्रतिबन्धात्मक वाक्यांश थप: "तर नेपाल सरकारको पूर्ण स्वामित्वभन्दा कम पचास प्रतिशतभन्दा बढी शेयर स्वामित्व भएको सार्वजनिक संस्थाले भोगचलन गरेको वा त्यस्तो संस्थाले प्राप्त गर्ने जग्गाको हकमा नेपाल सरकार, मन्त्रिपरिषद्ले निर्णय गरेबमोजिम हुनेछ।"',
    },
    {
      id: 'bhumi-52ka',
      targetActKey: 'भूमि सम्बन्धी ऐन, २०२१',
      targetSectionNum: '52क',
      displaySectionLabel: 'दफा ५२क (१) सट्टा; (३),(४) झिकिएको',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '२',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ३(२) र २०८३-०१-२० · दफा ४(१)',
      actionType: 'replace',
      matchTerms: ['दलित', 'भूमिहीन'],
      shortOverlayText:
        'अध्यादेशबाट सट्टा: भूमिहीन दलितलाई एक पटकका लागि २ वर्षभित्र जग्गा उपलब्ध वा खरिद गरी उपलब्ध गराइने; उपदफा (३) र (४) झिकिएका छन्।',
      fullAmendmentText:
        'दफा ५२क को उपदफा (१) सट्टा: "(१) नेपाल सरकारले भूमिहीन दलितलाई एक पटकका लागि यो उपदफा प्रारम्भ भएको मितिले दुई वर्षभित्र तोकिएबमोजिमको जग्गा उपलब्ध गराउनेछ। त्यसरी उपलब्ध गराउन जग्गा नभएमा नेपाल सरकारले खरिद गरी तोकिएबमोजिम जग्गा उपलब्ध गराउनेछ।" साथै अध्यादेश २०८३-०१-२० ले उपदफा (३) र (४) झिकेको छ।',
    },
    {
      id: 'bhumi-52kha',
      targetActKey: 'भूमि सम्बन्धी ऐन, २०२१',
      targetSectionNum: '52ख',
      displaySectionLabel: 'दफा ५२ख (४)(ग) सट्टा र (४क) थप',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '३',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ३(३)',
      actionType: 'replace',
      matchTerms: ['सुकुम', 'सुकुम्बासी', 'भूमिहीन'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ५२ख): स्थानीय तहको किटानी निर्णयसहित हाल उपयोग नभएको गौचर/हाट/बजारको जग्गा उपलब्ध हुन सक्ने; जोखिमयुक्त/नदी किनारकालाई अन्यत्र बसोबास व्यवस्था (४क)।',
      fullAmendmentText:
        'दफा ५२ख को उपदफा (४) खण्ड (ग) सट्टा: सुरु नापी हुँदा क्षेत्रीय नापी किताब वा लगतमा गौचर, हाट, हाटघाट वा बजार उल्लेख भएको तर हाल उपयोग नभएको भनी स्थानीय तहको कार्यपालिकाको किटानी निर्णयसहित लेखी आएमा दफा ५२ग को समयावधि अघिदेखि घरटहरा बनाई आवाद कमोत गरेकालाई उपलब्ध गराउन बाधा नपर्ने। उपदफा (४क) थप: नदी किनार, तालतलैया किनार, सडक मापदण्ड वा जोखिमयुक्त स्थानमा बसोबास गरेकालाई अन्यत्रै बसोबासको व्यवस्था मिलाउनुपर्ने।',
    },
    {
      id: 'bhumi-52ga',
      targetActKey: 'भूमि सम्बन्धी ऐन, २०२१',
      targetSectionNum: '52ग',
      displaySectionLabel: 'दफा ५२ग (३),(३क),(१०) र ५२ग१ थप',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '४',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ३(४)-(५)',
      actionType: 'replace',
      matchTerms: ['अव्यवस्थित', 'बसोबास'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ५२ग र नयाँ ५२ग१): कृषि ७% र आवास १२% न्यूनतम मूल्याङ्कन दस्तुर; २०६६ माघ २८ पछिकालाई उपलब्ध नहुने (१०); केन्द्र/जिल्ला समिति गठन (५२ग१)।',
      fullAmendmentText:
        'दफा ५२ग उपदफा (३) सट्टा: दफा ५२ग१ बमोजिमको समितिले अव्यवस्थित बसोबासीलाई कृषि जग्गामा न्यूनतम मूल्याङ्कनको ७% र आवास जग्गामा १२% दस्तुर लिई स्वामित्व उपलब्ध गराउन सक्ने। उपदफा (८) झिकिएको र (१०) थप: संवत् २०६६ साल माघ २८ गतेभन्दा पछि बसेका आधारमा जग्गा उपलब्ध नगरिने। साथै दफा ५२ग पछि नयाँ दफा ५२ग१ (समिति वा कार्यदलको गठन, अधिकार र असल नियत सुरक्षा) थपिएको छ।',
    },
    {
      id: 'bhumi-52ga1',
      targetActKey: 'भूमि सम्बन्धी ऐन, २०२१',
      targetSectionNum: '52ग1',
      anchorAfterSection: '52घ',
      displaySectionLabel: 'नयाँ दफा ५२ग१ थप (दफा ५२ग पछि)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '६',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ३(५)',
      actionType: 'insert_after',
      matchTerms: ['दण्ड', 'सजाय'],
      shortOverlayText:
        'नयाँ दफा ५२ग१ थप: भूमिहीन दलित, सुकुम्बासी र अव्यवस्थित बसोबासी व्यवस्थापनका लागि केन्द्र र जिल्ला स्तरमा समिति/कार्यदल गठन, अदालतसरह प्रमाण बुझ्ने अधिकार र असल नियत सुरक्षा।',
      fullAmendmentText:
        'दफा ५२ग पछि नयाँ दफा ५२ग१ थप: दफा ५२क, ५२ख र ५२ग को प्रयोजनका लागि नेपाल सरकारले केन्द्र र जिल्ला तहमा समिति वा कार्यदल गठन गर्ने, विगतका आयोगका स्रेस्ता/नक्सा समस्या समाधान गर्ने, अदालत सरह प्रमाण बुझ्ने र असल नियतले गरेको काममा मुद्दा नचलाइने व्यवस्था।',
    },
    {
      id: 'bhumi-61ka',
      targetActKey: 'भूमि सम्बन्धी ऐन, २०२१',
      targetSectionNum: '61क',
      anchorAfterSection: '61',
      displaySectionLabel: 'नयाँ दफा ६१क थप (दफा ६१ पछि)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '९',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ३(६)',
      actionType: 'insert_after',
      matchTerms: ['नियम', 'बनाउने'],
      shortOverlayText:
        'नयाँ दफा ६१क थप: यस ऐन र नियमको अधीनमा रही मन्त्रालयले आवश्यक निर्देशिका वा कार्यविधि बनाउन सक्ने।',
      fullAmendmentText:
        'दफा ६१ पछि नयाँ दफा ६१क थप: "६१क. निर्देशिका वा कार्यविधि बनाउन सक्ने: यो ऐन तथा यस ऐनअन्तर्गत बनेको नियमको अधीनमा रही मन्त्रालयले आवश्यक निर्देशिका वा कार्यविधि बनाउन सक्नेछ।"',
    },
  ],

  malpot_ain_2034: [
    {
      id: 'malpot-word-replace',
      targetActKey: 'मालपोत ऐन, २०३४',
      targetSectionNum: 'word_replace',
      displaySectionLabel: 'शब्द रूपान्तर ("मालपोत" → "भूमि प्रशासन")',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१३',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ५(६)',
      actionType: 'word_replace',
      shortOverlayText:
        'ऐनभरि रूपान्तर: "मालपोत कार्यालय" → "भूमि प्रशासन कार्यालय" र "मालपोत अधिकृत" → "भूमि प्रशासन अधिकृत" कायम।',
      fullAmendmentText:
        'अध्यादेश २०८३-०६-२७ दफा ५(६) र २०८३-०१-२० दफा ६(६): मालपोत ऐन, २०३४ को ठाउँठाउँमा रहेका "मालपोत कार्यालय" भन्ने शब्दहरूको सट्टा "भूमि प्रशासन कार्यालय" र "मालपोत अधिकृत" भन्ने शब्दहरूको सट्टा "भूमि प्रशासन अधिकृत" भन्ने शब्दहरू राखी रूपान्तर गरिएको छ।',
    },
    {
      id: 'malpot-2',
      targetActKey: 'मालपोत ऐन, २०३४',
      targetSectionNum: '2',
      displaySectionLabel: 'दफा २ खण्ड (ख१) सट्टा',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१०',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ५(१)',
      actionType: 'replace',
      matchTerms: ['परिभाषा', 'मालपोत'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा २ ख१): "भूमि प्रशासन अधिकृत" परिभाषित — प्रमुख भूमि प्रशासन अधिकृत, कार्यालय प्रमुख वा दफा ८ग बमोजिम तोकिएको अधिकृत।',
      fullAmendmentText:
        'दफा २ को खण्ड (ख१) सट्टा: "(ख१) \'भूमि प्रशासन अधिकृत\' भन्नाले नेपाल सरकारले नियुक्त गरेको प्रमुख भूमि प्रशासन अधिकृत, भूमि प्रशासन अधिकृत वा यस ऐनबमोजिम अधिकारी वा भूमि प्रशासन कार्यालयको प्रमुख वा दफा ८ग बमोजिम काम गर्न तोकिएको अधिकृत सम्झनुपर्छ।"',
    },
    {
      id: 'malpot-8ka',
      targetActKey: 'मालपोत ऐन, २०३४',
      targetSectionNum: '8क',
      displaySectionLabel: 'दफा ८क सट्टा (नापी नक्सा अद्यावधिक)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१०',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ५(२)',
      actionType: 'replace',
      matchTerms: ['नापी', 'नकसा', 'नक्सा', 'अद्यावधिक'],
      shortOverlayText:
        'अध्यादेशबाट सट्टा (दफा ८क): दर्ता स्रेस्ता अनुरूप नापी नक्सा अद्यावधिक गर्न भूमि प्रशासन कार्यालय वा स्थानीय तहले नापी कार्यालयमा पठाउने; एकरूपता नभए नापी विभागमा सुधार पठाउने।',
      fullAmendmentText:
        'दफा ८क सट्टा: दफा ७ र ८ बमोजिम कायम भएको दर्ता स्रेस्ता अनुरूप नापी नक्सा अद्यावधिक गर्नुपरेमा भूमि प्रशासन कार्यालय वा स्थानीय तहले सम्बन्धित नापी कार्यालय वा स्थानीय तहमा लेखी पठाउनुपर्ने; जग्गाको वास्तविक स्थिति र नापी नक्सामा एकरूपता नभए सुधारका लागि नापी विभागमा लेखी पठाउनुपर्ने।',
    },
    {
      id: 'malpot-8ga',
      targetActKey: 'मालपोत ऐन, २०३४',
      targetSectionNum: '8ग',
      anchorAfterSection: '8ख',
      displaySectionLabel: 'नयाँ दफा ८ग थप (स्थानीय तहको भूमि व्यवस्थापन शाखा)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '११',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ५(३)',
      actionType: 'insert_after',
      matchTerms: ['नजकै', 'अद्यावधिक', 'दर्ता'],
      shortOverlayText:
        'नयाँ दफा ८ग थप: तोकिएबमोजिम लिखत रजिष्ट्रेशन, नामसारी, दाखिल खारेज, लगत कट्टा, रोक्का तथा रोक्का फुकुवाको काम स्थानीय तहको भूमि व्यवस्थापन शाखाले समेत गर्न सक्ने।',
      fullAmendmentText:
        'दफा ८ख पछि नयाँ दफा ८ग थप: "८ग. रजिष्ट्रेशन सम्बन्धी काम स्थानीय तहले समेत गर्नसक्ने: (१) तोकिएबमोजिमको लिखत रजिष्ट्रेशन, नामसारी, दाखिल खारेज, लगत कट्टा, रोक्का तथा रोक्का फुकुवा गर्ने काम सम्बन्धित स्थानीय तहको भूमि व्यवस्थापन शाखाले समेत गर्न सक्नेछ।"',
    },
    {
      id: 'malpot-32kha',
      targetActKey: 'मालपोत ऐन, २०३४',
      targetSectionNum: '32ख',
      displaySectionLabel: 'दफा ३२ख सट्टा (काम कारबाही बदर)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१२',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ५(४)',
      actionType: 'replace',
      matchTerms: ['बदर', 'कारबाही', 'काम'],
      shortOverlayText:
        'अध्यादेशबाट सट्टा (दफा ३२ख): भूमि प्रशासन अधिकृत वा स्थानीय तहले गरेको लिखत/नामसारी/दाखिल खारेजमा गम्भीर त्रुटि भए अदालतमा उजुरी पर्नुअघि महानिर्देशकले बदर गरी पुनः निर्णय गर्न सक्ने।',
      fullAmendmentText:
        'दफा ३२ख सट्टा: "३२ख. काम कारबाही बदर गर्नसक्ने: (१) भूमि प्रशासन अधिकृत वा स्थानीय तहको भूमि व्यवस्थापन शाखाले पारित गरेको लिखत, जग्गाको नामसारी, दाखिल खारेज, लगत कट्टा तथा दफा ७(३) विवरण संशोधन गर्दा गम्भीर त्रुटि भएको अदालतमा उजुरी पर्नुअघि निवेदन वा कुनै व्यहोराले थाहा भएमा भूमि व्यवस्थापन तथा अभिलेख विभागका महानिर्देशकले निर्णय बदर गरी पुनः निर्णय गर्न सक्नेछ।"',
    },
    {
      id: 'malpot-33ka',
      targetActKey: 'मालपोत ऐन, २०३४',
      targetSectionNum: '33क',
      anchorAfterSection: '33',
      displaySectionLabel: 'नयाँ दफा ३३क थप (निर्देशिका/कार्यविधि)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१३',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ५(५)',
      actionType: 'insert_after',
      matchTerms: ['नियम', 'अधिकार'],
      shortOverlayText:
        'नयाँ दफा ३३क थप: यो ऐन तथा नियमको अधीनमा रही मन्त्रालयले आवश्यक निर्देशिका वा कार्यविधि बनाउन सक्ने।',
      fullAmendmentText:
        'दफा ३३ पछि नयाँ दफा ३३क थप: "३३क. निर्देशिका वा कार्यविधि बनाउनसक्ने: यो ऐन तथा यस ऐनअन्तर्गत बनेको नियमको अधीनमा रही मन्त्रालयले आवश्यक निर्देशिका वा कार्यविधि बनाउन सक्नेछ।"',
    },
  ],

  jagga_napjanch_ain_2019: [
    {
      id: 'napjanch-word-replace',
      targetActKey: 'जग्गा (नापजाँच) ऐन, २०१९',
      targetSectionNum: 'word_replace',
      displaySectionLabel: 'शब्द रूपान्तर ("मालपोत कार्यालय" → "भूमि प्रशासन कार्यालय")',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा २ र २०८३-०१-२० · दफा ३',
      actionType: 'word_replace',
      shortOverlayText:
        'ऐनभरि रूपान्तर: यस ऐनका ठाउँठाउँमा रहेका "मालपोत कार्यालय" को सट्टा "भूमि प्रशासन कार्यालय" कायम गरिएको छ।',
      fullAmendmentText:
        'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश, २०८३ (दफा २) र केही नेपाल ऐन संशोधन गर्ने अध्यादेश, २०८३-०१-२० (दफा ३) अनुसार जग्गा (नापजाँच) ऐन, २०१९ को ठाउँठाउँमा रहेका "मालपोत कार्यालय" भन्ने शब्दहरूको सट्टा "भूमि प्रशासन कार्यालय" राखी रूपान्तर गरिएको छ।',
    },
  ],

  guthi_sansthan_ain_2033: [
    {
      id: 'guthi-42kha',
      targetActKey: 'गुठी संस्थान ऐन, २०३३',
      targetSectionNum: '42ख',
      anchorAfterSection: '42',
      displaySectionLabel: 'नयाँ दफा ४२ख थप (दफा ४२क पछि)',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '९',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ४',
      actionType: 'insert_after',
      matchTerms: ['गुठी', 'योगदान', 'रकम'],
      shortOverlayText:
        'नयाँ दफा ४२ख थप: नेपाल सरकार, प्रदेश सरकार वा स्थानीय तहले गुठी अधीनस्थ जग्गा समेत पर्ने गरी जग्गा एकीकरण आयोजना सञ्चालन गरेमा संस्थानले प्राकृतिक व्यक्ति सरह योगदान गर्नुपर्ने।',
      fullAmendmentText:
        'दफा ४२क पछि नयाँ दफा ४२ख थप: "४२ख. संस्थानले प्राकृतिक व्यक्ति सरह योगदान गर्नुपर्ने: नेपाल सरकार, प्रदेश सरकार वा स्थानीय तहले गुठी अधीनस्थ जग्गासमेत पर्नेगरी जग्गा एकीकरण आयोजना सञ्चालन गरेमा संस्थानले प्राकृतिक व्यक्ति सरह योगदान गर्नुपर्नेछ।"',
    },
  ],

  bhuupayog_ain_2076: [
    {
      id: 'bhuupayog-8',
      targetActKey: 'भूउपयोग ऐन, २०७६',
      targetSectionNum: '8',
      displaySectionLabel: 'दफा ८ उपदफा (२क) थप र (३) सट्टा',
      ordinancePdfName: ORD_BHUMI_NAME,
      ordinancePdfPath: ORD_BHUMI_PATH,
      ordinancePage: '१३',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ · दफा ६',
      actionType: 'replace',
      matchTerms: ['भूउपयोग', 'परिवर्तन', 'परिषद्', 'परिषद'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ८): निवेदन मनासिब देखिए स्थानीय भूउपयोग परिषद्ले एक पटकका लागि भूउपयोग परिवर्तन गर्न सक्ने (२क); फरक प्रयोजनमा प्रादेशिक परिषद्समक्ष अनुरोध गर्ने (३ सट्टा)।',
      fullAmendmentText:
        'दफा ८ मा उपदफा (२क) थप: स्थानीय भूउपयोग परिषद्ले मनासिब देखिए एक पटकका लागि भूउपयोग परिवर्तन गर्न सक्ने। उपदफा (३) सट्टा: परिवर्तन गरी कायम गरिएभन्दा फरक प्रयोजनमा प्रयोग गर्नुपरे आधार र कारण खुलाई पुनः स्थानीय परिषद्मा निवेदन दिनुपर्ने र मनासिब देखिए प्रादेशिक भूउपयोग परिषद्समक्ष अनुरोध गर्नुपर्ने।',
    },
  ],

  van_ain_2076: [
    {
      id: 'van-2',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '2',
      displaySectionLabel: 'दफा २ परिभाषा संशोधन ((घ१) थप र (झ) सट्टा)',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '१',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(१)',
      actionType: 'amend',
      matchTerms: ['परिभाषा', 'प्रसङ्ग'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा २): "कार्यालय" (वृक्ष सुधार तथा भू-परिधि संरक्षण) थप र "डिभिजनल वन अधिकृत" परिभाषा परिमार्जन।',
      fullAmendmentText:
        'वन सम्बन्धी केही नेपाल ऐनलाई संशोधन गर्ने अध्यादेश, २०८३-०६-२७ दफा २(१): खण्ड (घ१) "कार्यालय" परिभाषा थप र खण्ड (झ) "डिभिजनल वन अधिकृत" सट्टा।',
    },
    {
      id: 'van-3',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '3',
      displaySectionLabel: 'दफा ३(२) प्रतिबन्धात्मक वाक्यांश र ३(२क) थप',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '२',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(२)',
      actionType: 'amend',
      matchTerms: ['स्वामित्व', 'वन'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ३): अभिलेखमा वन/बुट्यान जनिएको तर फिल्डमा वन नभएको संवत् २०६६ माघ २८ अघिको आवाद कमोत जग्गा पुनः नक्साङ्कन गरी सरकारको नाममा कायम गर्न सकिने।',
      fullAmendmentText:
        'दफा ३ को उपदफा (२) मा प्रतिबन्धात्मक वाक्यांश र उपदफा (२क) थप: संवत् २०६६ साल माघ २८ गते अगावैदेखि आवाद कमोतमा रहेको तर फिल्डमा वन नभएको जग्गा एकपटकका लागि पुनः नक्साङ्कन गरी वन क्षेत्रबाट छुट्याई नेपाल सरकारको नाममा कायम गरी अद्यावधिक गर्न बाधा नपर्ने।',
    },
    {
      id: 'van-26ka',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '26क',
      anchorAfterSection: '26',
      displaySectionLabel: 'नयाँ दफा २६क थप',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '८',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(९)',
      actionType: 'insert_after',
      matchTerms: ['कबुलियती', 'साझेदारी', 'वन'],
      shortOverlayText:
        'नयाँ दफा २६क थप (अध्यादेश २०८३-०६-२७): वन क्षेत्र विकास तथा साझेदारी/कबुलियती व्यवस्थापनसम्बन्धी विशेष व्यवस्था थप।',
      fullAmendmentText:
        'अध्यादेश २०८३-०६-२७ दफा २(९) द्वारा वन ऐन, २०७६ को दफा २६ पछि नयाँ दफा २६क थपिएको छ।',
    },
    {
      id: 'van-28-31',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '28',
      displaySectionLabel: 'दफा २८–३१ (धार्मिक/सामुदायिक वन अधिकारी व उपभोक्ता कोड)',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '९',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(१०)-(१३)',
      actionType: 'amend',
      matchTerms: ['धार्मिक', 'वन'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा २८–३१): "डिभिजनल वन अधिकृत" को सट्टा "प्रदेश सरकार, मन्त्रिपरिषद्", "प्रदेश वन निर्देशक" को सट्टा "महानिर्देशक", उपभोक्ता समूहलाई राष्ट्रिय कोड।',
      fullAmendmentText:
        'दफा २८ (धार्मिक वन) मा प्रदेश सरकार मन्त्रिपरिषद्, दफा २९ र ३० मा महानिर्देशक र दफा ३१(२क) मा उपभोक्ता समूहको राष्ट्रिय कोड विभागले उपलब्ध गराउने व्यवस्था थपिएको छ।',
    },
    {
      id: 'van-34',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '34',
      displaySectionLabel: 'दफा ३४ उपदफा (६) र (७) थप',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '११',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(१४)',
      actionType: 'amend',
      matchTerms: ['सामुदायिक', 'वन'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ३४): उपदफा (६) र (७) थप — सामुदायिक वन उपभोक्ता समूहको आय तथा स्थानीय तह/निजी क्षेत्र सहकार्य सम्बन्धी प्रावधान।',
      fullAmendmentText:
        'वन ऐन, २०७६ को दफा ३४ को उपदफा (५) पछि उपदफा (६) र (७) थप गरिएको छ।',
    },
    {
      id: 'van-42',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '42',
      displaySectionLabel: 'दफा ४२ सट्टा (वन क्षेत्रको प्रयोग र सट्टा जग्गा)',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '१२',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(१५) र २०८३-०१-२० · दफा १८(५)',
      actionType: 'replace',
      matchTerms: ['वनक्षेत्र', 'प्रयोग', 'वन क्षेत्र'],
      shortOverlayText:
        'अध्यादेशबाट सट्टा (दफा ४२): राष्ट्रिय प्राथमिकता/गौरव आयोजना वा उद्योगले वन क्षेत्र प्रयोग गर्दा सट्टा जग्गा वा निर्धारित राजस्व र प्रसारण लाइन राइट-अफ-वेमा ५ गुणा वृक्षारोपण र ५०% राजस्व वन विकास कोषमा।',
      fullAmendmentText:
        'दफा ४२ को सट्टा नयाँ दफा ४२ (१)-(१२) राखिएको छ: राष्ट्रिय प्राथमिकताप्राप्त आयोजना, लगानी बोर्ड वा राष्ट्रिय गौरवका आयोजनालाई वन क्षेत्र प्रयोग स्वीकृति, आधारभूत सार्वजनिक पूर्वाधारमा छुट, प्रसारण लाइन टावर प्याड १०% र राइट-अफ-वे ५ गुणा वृक्षारोपण खर्च, तथा सङ्कलित राजस्वको ५०% वन विकास कोषमा जम्मा हुने।',
    },
    {
      id: 'van-44-45',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '45',
      displaySectionLabel: 'दफा ४५ (वन विकास कोषमा खण्ड (घ१),(घ२) थप)',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '१६',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(१७)',
      actionType: 'amend',
      matchTerms: ['कोष', 'विकास', 'वन'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ४५): वन विकास कोषमा रकम दाखिला हुने स्रोतहरू (खण्ड घ१ र घ२) विस्तार।',
      fullAmendmentText:
        'वन ऐन, २०७६ को दफा ४५ को उपदफा (२) को खण्ड (घ) पछि खण्ड (घ१) र (घ२) थप गरिएको छ।',
    },
    {
      id: 'van-71ka-79ka',
      targetActKey: 'वन ऐन, २०७६',
      targetSectionNum: '71',
      anchorAfterSection: '71',
      displaySectionLabel: 'नयाँ दफा ७१क, ७४क र ७९क थप',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '२०',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा २(२२)-(२५)',
      actionType: 'insert_after',
      matchTerms: ['निकासी', 'पैठारी', 'विभाग'],
      shortOverlayText:
        'नयाँ दफा ७१क, ७४क र ७९क थप: वनपैदावार निकासी/पैठारी र विकास आयोजना EIA अघि विभागको अनुमति (७१क, ७४क) तथा सुराकी परिचालन (७९क)।',
      fullAmendmentText:
        'दफा ७१ पछि ७१क (वनपैदावार निकासी/पैठारी अनुमति), दफा ७४ पछि ७४क (विकास आयोजनाको वातावरणीय अध्ययनअघि वन विभागको अनुमति), र दफा ७९ पछि ७९क (सुराकी परिचालन) थपिएका छन्।',
    },
  ],

  rashtriya_nikunja_ain_2029: [
    {
      id: 'nikunja-3kha',
      targetActKey: 'राष्ट्रिय निकुञ्ज तथा वन्यजन्तु संरक्षण ऐन, २०२९',
      targetSectionNum: '3ख',
      displaySectionLabel: 'दफा ३ख उपदफा (७) र (८) थप',
      ordinancePdfName: ORD_VAN_NAME,
      ordinancePdfPath: ORD_VAN_PATH,
      ordinancePage: '२४',
      ordinanceRefLabel: 'अध्यादेश २०८३-०६-२७ (वन) · दफा ३',
      actionType: 'amend',
      matchTerms: ['मध्यवर्ती', 'संरक्षण', 'व्यवस्थापन'],
      shortOverlayText:
        'अध्यादेश संशोधन (दफा ३ख): मध्यवर्ती क्षेत्रको नदीखोलाबाट स्थानीय विकास/प्रकोपका लागि ढुङ्गा-गिटी-बालुवा संकलन (७) र २०६६ माघ २८ अघिको आवाद कमोत पुनः नक्साङ्कन (८) थप।',
      fullAmendmentText:
        'दफा ३ख मा उपदफा (७) र (८) थप: (७) मध्यवर्ती क्षेत्रभित्रको नदीखोलाबाट प्रकोप व्यवस्थापन वा स्थानीय पूर्वाधारका लागि ढुङ्गा, गिटी, बालुवा संकलन व्यवस्था; (८) २०६६ माघ २८ अघिदेखि आवाद कमोत तर वन/बुट्यान नभएको जग्गा एकपटक पुनः नक्साङ्कन गरी सरकारको नाममा कायम गर्ने।',
    },
  ],

  nizamati_sewa_ain_2049: [
    {
      id: 'nizamati-52-53',
      targetActKey: 'निजामती सेवा ऐन, २०४९',
      targetSectionNum: '53',
      displaySectionLabel: 'दफा ५३ सट्टा (कर्मचारी गुनासो सुनुवाइ) र ५२ संशोधन',
      ordinancePdfName: ORD_01_NAME,
      ordinancePdfPath: ORD_01_PATH,
      ordinancePage: '५',
      ordinanceRefLabel: 'अध्यादेश २०८३-०१-२० · दफा १०',
      actionType: 'replace',
      matchTerms: ['गुनासो', 'युनियन', 'निजामती'],
      shortOverlayText:
        'अध्यादेशबाट सट्टा (दफा ५३): ट्रेड युनियन प्रतिनिधित्व व्यवस्था परिमार्जन र कर्मचारीको पीरमर्का/गुनासो ३० दिनभित्र फर्स्यौट गर्ने नयाँ व्यवस्था; दफा ७३क झिकिएको।',
      fullAmendmentText:
        'अध्यादेश २०८३-०१-२० दफा १०: निजामती सेवा ऐन, २०४९ को दफा २(ज१),(ज२) र ७३क झिकिएको, दफा ५२ मा ट्रेड युनियन प्रतिनिधित्व शब्द झिकिएको, र दफा ५३ को सट्टा कार्यालय प्रमुखमार्फत ३० दिनभित्र गुनासो सुनुवाइ र पुनरावलोकन व्यवस्था राखिएको छ।',
    },
  ],
};

function asciiSectionNorm(s: string): string {
  return (s || '')
    .replace(/[०-९]/g, d => String('०१२३४५६७८९'.indexOf(d)))
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Returns concrete section-level amendments applied by Folder 3 ordinances
 * onto a target Act PDF (used for non-destructive canvas strikethrough + inline overlay).
 */
export function findSectionAmendmentsForPdf(params: {
  targetPdfName: string;
  targetPdfPath?: string;
  allRows?: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
}): OrdinanceSectionAmendment[] {
  const { targetPdfName, targetPdfPath, allRows = [], cachedDafaMap } = params;
  const actKey = detectTargetActKey(targetPdfName, targetPdfPath);
  if (!actKey) return [];

  // Resolve real pdfPath from allRows when present
  const ordRows = allRows.filter(
    r => r.folder_id === '३.' || (r.folder_name && r.folder_name.includes('अध्यादेश'))
  );
  const pathByName = new Map<string, string>();
  for (const r of ordRows) {
    if (r.pdf_name && r.pdf_path && !pathByName.has(r.pdf_name)) {
      pathByName.set(r.pdf_name, r.pdf_path);
    }
  }

  const baseList = (STATIC_ACT_AMENDMENTS[actKey] || []).map(item => ({
    ...item,
    ordinancePdfPath: pathByName.get(item.ordinancePdfName) || item.ordinancePdfPath,
  }));

  // Also include any dynamically added/edited custom ordinance section rows in Folder 3
  // that explicitly mention both this Act family keyword & a section number not already listed
  const seenSections = new Set(baseList.map(i => asciiSectionNorm(i.targetSectionNum)));
  const actMatchToken =
    actKey === 'bhumi_ain_2021'
      ? 'भूमि सम्बन्धी ऐन'
      : actKey === 'malpot_ain_2034'
      ? 'मालपोत ऐन'
      : actKey === 'jagga_napjanch_ain_2019'
      ? 'नापजाँच'
      : actKey === 'guthi_sansthan_ain_2033'
      ? 'गुठी संस्थान'
      : actKey === 'bhuupayog_ain_2076'
      ? 'भूउपयोग ऐन'
      : actKey === 'van_ain_2076'
      ? 'वन ऐन'
      : actKey === 'rashtriya_nikunja_ain_2029'
      ? 'राष्ट्रिय निकुञ्ज'
      : 'निजामती सेवा ऐन';

  for (const row of ordRows) {
    const dafaRec = cachedDafaMap?.get(buildDafaSummaryDocId(row));
    const sumText =
      dafaRec && !isDirtyOrIncompleteDafaRecord(dafaRec) ? dafaRec.summaryNepali : row.title_name || '';
    const combined = `${row.title_name || ''} ${sumText}`;
    if (!combined.includes(actMatchToken)) continue;

    for (const m of combined.matchAll(/दफा\s*([०-९0-9]{1,3}[क-ह]?(?:[०-९0-9])?)/g)) {
      const secAscii = asciiSectionNorm(m[1]);
      if (!secAscii || seenSections.has(secAscii)) continue;
      seenSections.add(secAscii);
      baseList.push({
        id: `dyn-${actKey}-${secAscii}`,
        targetActKey: actMatchToken,
        targetSectionNum: secAscii,
        displaySectionLabel: `दफा ${m[1]} (अध्यादेश संशोधन)`,
        ordinancePdfName: row.pdf_name,
        ordinancePdfPath: row.pdf_path,
        ordinancePage: row.title_page || '१',
        ordinanceRefLabel: `${row.pdf_name.replace(/\.pdf$/i, '')} · ${row.section_id || 'दफा'}`,
        actionType: 'amend',
        shortOverlayText: sumText.slice(0, 175) + (sumText.length > 175 ? '…' : ''),
        fullAmendmentText: sumText,
      });
    }
  }

  return baseList;
}

/**
 * Dynamically scans Folder 3 (अध्यादेश) and custom rows/summaries
 * to find any amending ordinances that apply to a given target PDF or section.
 */
export function findApplicableOrdinances(params: {
  targetPdfName: string;
  targetSectionId?: string;
  allRows: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
}): OrdinanceMatchInfo[] {
  const { targetPdfName, targetSectionId, allRows, cachedDafaMap } = params;
  if (!targetPdfName) return [];

  const actKey = detectTargetActKey(targetPdfName);
  const targetCanon = canonicalPdfKey(targetPdfName);
  const results: OrdinanceMatchInfo[] = [];
  const seenOrdinanceNames = new Set<string>();

  const sectionAmendments = findSectionAmendmentsForPdf({
    targetPdfName,
    allRows,
    cachedDafaMap,
  });

  if (sectionAmendments.length > 0) {
    const normTargetSec = asciiSectionNorm(targetSectionId || '').replace(/[^\dक-ह]/g, '');
    const grouped = new Map<string, OrdinanceSectionAmendment[]>();
    for (const am of sectionAmendments) {
      const list = grouped.get(am.ordinancePdfName) || [];
      list.push(am);
      grouped.set(am.ordinancePdfName, list);
    }
    for (const [ordName, ams] of grouped.entries()) {
      const focused =
        normTargetSec
          ? ams.find(
              a =>
                asciiSectionNorm(a.targetSectionNum) === normTargetSec ||
                asciiSectionNorm(a.targetSectionNum).startsWith(normTargetSec)
            ) || ams[0]
          : ams[0];
      seenOrdinanceNames.add(ordName);
      results.push({
        ordinancePdfName: ordName,
        ordinancePdfPath: focused.ordinancePdfPath,
        amendedActName: focused.targetActKey,
        amendmentTitle: focused.displaySectionLabel,
        summaryText:
          ams.length === 1
            ? focused.fullAmendmentText
            : `${focused.shortOverlayText} (थप संशोधित दफा: ${ams.map(a => a.displaySectionLabel).join(', ')})`,
        page: focused.ordinancePage,
      });
    }
    return results;
  }

  // Folder 3 rows fallback for rules/related documents
  const ordinanceRows = allRows.filter(
    r => r.folder_id === '३.' || (r.folder_name && r.folder_name.includes('अध्यादेश'))
  );

  for (const row of ordinanceRows) {
    const pdfName = row.pdf_name || '';
    if (!pdfName || seenOrdinanceNames.has(pdfName)) continue;

    const lowerPdf = pdfName.toLowerCase();
    const subfolder = (row.subfolder_name || '').toLowerCase();

    let isMatch = false;
    let amendedAct = 'सम्बन्धित प्रचलित ऐन';

    if (lowerPdf.includes('भूमि') || subfolder.includes('भुमि') || subfolder.includes('भूमि')) {
      if (
        !actKey &&
        (targetCanon.includes('भूमि') ||
          targetCanon.includes('जग्गा') ||
          targetCanon.includes('मालपोत') ||
          targetCanon.includes('भूउपयोग') ||
          targetCanon.includes('गुठी'))
      ) {
        isMatch = true;
        amendedAct = 'भूमि सम्बन्धी ऐन / नियम';
      }
    } else if (lowerPdf.includes('वन') || subfolder.includes('वन')) {
      if (!actKey && (targetCanon.includes('वन') || targetCanon.includes('निकुञ्ज'))) {
        isMatch = true;
        amendedAct = 'वन सम्बन्धी ऐन / नियम';
      }
    }

    if (isMatch) {
      seenOrdinanceNames.add(pdfName);
      const dafaRec = cachedDafaMap?.get(buildDafaSummaryDocId(row));
      const summary =
        dafaRec && !isDirtyOrIncompleteDafaRecord(dafaRec)
          ? dafaRec.summaryNepali
          : row.title_name || 'यस अध्यादेशले प्रचलित कानुनका व्यवस्थामा संशोधन तथा परिमार्जन गर्दछ।';

      results.push({
        ordinancePdfName: pdfName,
        ordinancePdfPath: row.pdf_path,
        amendedActName: amendedAct,
        amendmentTitle: row.title_name || row.pdf_name,
        summaryText: summary,
        page: row.title_page || row.anusuchi_print_page || '१',
      });
    }
  }

  return results;
}
