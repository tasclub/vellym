import type { PluginDiagnostic } from "./diagnostics.js";
import type { PluginIndexValue, PluginResourceRecord } from "./records.js";
import type { PluginLocalizedText } from "./text.js";
import type { SummaryMethod } from "./summary.js";

/**
 * 汎用レンダラが扱える値の型。
 *
 * プラグインは自前の入力欄を作らず、この型のどれかを宣言する。アクセシビリティ、
 * 日英表示、キーボード操作、静的版での動作は、既存のレンダラ側で担保される。
 */
export type PluginValueType =
  | "text"
  | "multiline"
  | "number"
  | "boolean"
  /** `YYYY-MM-DD`の文字列。YAMLの日付型は使わない（パーサとタイムゾーンの解釈差を避ける） */
  | "date"
  | "select"
  | "multiselect"
  /** 参照先の`metadata.name`。内部リンクと同じ解決先 */
  | "reference";

/**
 * Paper width requested by a view; omitted means the normal reading measure.
 * `workspace` (detail views): the view gets the whole area under the product header, without the
 * document tree, breadcrumbs, outline and title band; the host shows a bar with "back", the title
 * and the page actions instead.
 */
export type PluginPaperWidth = "wide" | "full" | "workspace";

export interface PluginSelectOption {
  value: string;
  label: PluginLocalizedText;
  /**
   * 表示名の前に置く記号。`□`、`✓`、`△`のような1文字を想定する。
   *
   * 状態を**色だけで伝えないため**にある。記号と文言の両方を出す。
   * **hostが記号を推測しない。** どの値がどの記号にあたるかを知っているのは
   * プラグインだけである。読み上げには表示名だけが載る。
   */
  symbol?: string;
}

/** 一覧の列 */
export interface PluginColumnDescriptor {
  id: string;
  label: PluginLocalizedText;
  /** 索引行のキー。省略時は`id`と同じ */
  valueKey?: string;
  type?: PluginValueType;
  options?: readonly PluginSelectOption[];
  sortable?: boolean;
  filterable?: boolean;
  /**
   * 副次的な情報として1行へ畳む列。20,000件が入りうる一覧で、行を縦に
   * 積み上げないための指定である。
   */
  secondary?: boolean;
  /**
   * 表の列にも行内の副次情報にも出さない列。省略時は`false`。
   *
   * 列として見せないが、絞り込みと並べ替えに使える項目のためにある。
   * **`filterable`・`sortable`の指定どおりにだけ効く。** 隠すことと
   * 使えなくすることは別のことなので、`hidden`の列も絞り込み欄と
   * 並べ替えの選択には出る。
   */
  hidden?: boolean;
  /**
   * Marks a cell when the row's `valueKey` is true, e.g. a status outside the row's own
   * definition. The host appends the label after the value; colour is never the only signal.
   */
  marker?: { valueKey: string; label: PluginLocalizedText };
  /**
   * 選んだ行へまとめて書き込むときの`spec`内の位置。宣言した列だけが
   * 一括編集の対象になる。
   *
   * **hostが「選択肢がある列なら一括できる」と推測しない。** 同じ値を大量の
   * リソースへ書く操作は取り消しにくく、どこまでを許すかはプラグインが決める。
   * 自由入力の項目には宣言しない。
   */
  editPath?: readonly string[];
}

export type PluginFilterOperator =
  | "equals"
  | "in"
  /**
   * 列挙した値の**どれでもない**。
   *
   * 「既定では完了を出さない」のような条件は、含めるものを数え上げるのではなく
   * 除くものを数え上げる。値が未設定のもの、定義から外れたものが、
   * 数え上げ漏れで一覧から消えるのを避ける。
   */
  | "not-in"
  | "contains"
  | "exists";

export interface PluginFilterDescriptor {
  columnId: string;
  operator: PluginFilterOperator;
  value?: PluginIndexValue;
  /**
   * 外せる切替として画面に出すときの文言。`defaultFilters`へ付けたときだけ使う。
   * 省略すると切替を出さず、外せない絞り込みになる。
   *
   * **効いているときと外したときの両方を宣言する。** 押した結果どうなるかではなく、
   * **いま何が表示されているか**を書く。切替は押しても位置も形も変わらないため、
   * 文言が変わらないと入と切のどちらなのか読めない。
   *
   * **hostが文言を持たない。** 「未完了のみ」のような語は、その種別を知る
   * プラグインだけが正しく書ける。
   */
  toggleLabels?: {
    /** 絞り込みが効いているとき（例: 「未完了のみ」） */
    applied: PluginLocalizedText;
    /** 外したとき（例: 「すべて表示中」） */
    cleared: PluginLocalizedText;
  };
}

export interface PluginSortDescriptor {
  columnId: string;
  direction: "asc" | "desc";
}

/** 一覧ビュー */
export interface PluginListViewDescriptor {
  type: "list";
  id: string;
  kind: string;
  /** `wide` matches the existing list width; `full` uses the available workspace width. */
  paperWidth?: PluginPaperWidth;
  /** Node側で解決した、自前rendererに必要な最小データ。 */
  rendererData?: Readonly<Record<string, unknown>>;
  title: PluginLocalizedText;
  columns: readonly PluginColumnDescriptor[];
  /** Aggregations over all currently visible index rows. */
  /**
   * Totals over the list. `options` (choice values with display names, in definition order) lets
   * a breakdown and select groups show names instead of stored values.
   */
  summary?: readonly {
    valueKey: string; type: PluginValueType; method: SummaryMethod; label: PluginLocalizedText;
    options?: readonly { value: string; label: PluginLocalizedText }[];
    groupBy?: { valueKey: string; type: PluginValueType; order?: readonly string[]; options?: readonly { value: string; label: PluginLocalizedText }[] };
  }[];
  defaultSort?: PluginSortDescriptor;
  /**
   * この一覧に出る集合そのものを決める絞り込み。**利用者が外せない。**
   * 「この一覧に出るのはこのチケット管理に属するものだけ」のような、
   * 一覧の同一性に関わる条件をここへ置く。
   */
  scopeFilters?: readonly PluginFilterDescriptor[];
  /**
   * 初期表示の絞り込み。利用者が外せる。既定で未完了だけを見せるといった
   * 見せ方の初期値をここへ置く。変えた値は個人設定として保持され、正本へは書かない。
   */
  defaultFilters?: readonly PluginFilterDescriptor[];
  /**
   * 1件も無いときの誘導。エラー画面にしない。定義リソースが無い状態も
   * ここで扱う（一覧は出し、定義の作成へ誘導する）。
   */
  emptyState?: {
    message: PluginLocalizedText;
    commandId?: string;
  };
}

/** 詳細ビューの項目 */
export interface PluginFieldDescriptor {
  id: string;
  label: PluginLocalizedText;
  type: PluginValueType;
  /**
   * `spec`内の位置。`["status"]`、`["fields", "priority"]`のように書く。
   * 保存時はこのpathへ書き戻される。
   */
  path: readonly string[];
  /**
   * 現在値を読む索引行のキー。省略すると`id`を使う。
   *
   * projectorが付けたキーと項目の`id`が違う場合に宣言する。**hostは`path`から
   * キーを組み立てない。** 組み立てると、あるプラグインの命名規約が汎用の
   * レンダラへ染み出す。
   */
  valueKey?: string;
  options?: readonly PluginSelectOption[];
  /**
   * `type: "reference"`のときだけ意味を持つ。`true`は値が`metadata.name`の
   * **配列**であることを示す（YAMLでは`[ticket-a, ticket-b]`）。
   *
   * 新しい型ではなく`reference`の修飾である。既存のYAMLとJSON Schemaを壊さない
   * ため、この指定が無ければ今までどおり単一の文字列である。
   * 編集・一覧・集計での振る舞いは`multiselect`と同じにする。
   * **親（1つだけ持つ関係）には使わない。**
   */
  multiple?: boolean;
  required?: boolean;
  /**
   * 定義に無い項目や、型が定義と合わない値に付ける。値は保持したまま
   * 読み取り専用で見せる。**勝手に消さない。**
   */
  readOnly?: boolean;
  description?: PluginLocalizedText;
}


/** 詳細ビュー */
export interface PluginDetailViewDescriptor {
  type: "detail";
  id: string;
  kind: string;
  /** Optional paper width, shared with list views. */
  paperWidth?: PluginPaperWidth;
  /** Node側で解決した、自前rendererに必要な最小データ。 */
  rendererData?: Readonly<Record<string, unknown>>;
  fields: readonly PluginFieldDescriptor[];
  /**
   * 説明本文の扱い。`"blocks"`にすると、通常のPage編集と同じエディタと
   * 同じ保存経路を使う。未保存離脱の保護、保存失敗時の入力保持、外部変更と
   * 競合からの復旧もそのまま働く。専用の仕組みを作らない。
   */
  body: "blocks" | "none";
  /**
   * `fields`のどれにも当てはまらない`spec`の値をどうするか。既定は`"read-only"`。
   *
   * descriptorはkind単位、値はリソース単位であるため、「利用者が定義を消した後も
   * 個々のリソースに残っている値」をdescriptorへ列挙できない。宣言で表現できない
   * この差を、レンダラ側の規則として宣言する。
   *
   * `"read-only"`は値を保持したまま読み取り専用で見せる。`"hidden"`は出さない。
   * **どちらも値を消さない。** 表示しないことと削除することを混同しない。
   */
  undeclaredFields?: "read-only" | "hidden";
  /**
   * Show the resources whose `reference` fields point at this one. The host finds them from
   * the index rows with this descriptor's reference fields; it knows no kind. `statusField` names
   * the field shown as each one's state (its `options` give the label).
   */
  referencedBy?: { statusField?: string };
  /**
   * Show the Git commits whose message contains this resource's `metadata.name` exactly. The host
   * reads them after the detail is shown, in live mode only (never in static output).
   */
  relatedCommits?: boolean;
  /**
   * 未宣言として見せる索引行キーの接頭辞。省略すると未宣言を1つも出さない。
   *
   * 索引行には`tracker`のような、利用者へ見せる意味を持たないキーも入る。
   * どこからが「利用者が定義した項目」かはプラグインしか知らない。
   * **hostが接頭辞を推測しない。**
   */
  undeclaredKeyPrefix?: string;
  /**
   * この詳細の親にあたるリソース。保存後や「戻る」の行き先になる。
   *
   * 詳細はkind単位のdescriptorだが、親はリソースごとに変わる。開いている
   * リソースから解決した結果をここへ入れる。
   */
  parent?: { name: string; title: PluginLocalizedText };
}

export type PluginViewDescriptor =
  | PluginListViewDescriptor
  | PluginDetailViewDescriptor;

/**
 * 利用者が正本YAMLへ書いた定義を読むための文脈。
 *
 * ステータスや項目のように、**何を索引に載せるか・何を画面に出すかが
 * 利用者の定義で決まる**プラグインのために用意する。定義は正本YAMLなので、
 * 読み込みのたびに解決し直され、定義を変えれば反映される。
 */
export interface PluginDefinitionContext {
  /**
   * 指定kindのレコードを返す。
   *
   * **定義リソースのような少数の集合にだけ使う。** チケット本体のような
   * 大量のkindへ使うと、`spec`が丸ごと常駐する。一覧の元データは
   * `registerRecordProjection`で作る索引行であり、この関数ではない。
   */
  records(kind: string): readonly PluginResourceRecord[];
  /**
   * 定義リソースそのものの不整合を報告する。
   *
   * `registerRecordProjection`のfactoryを組み立てる間だけhostが渡す。定義を使う
   * データ1件ごとのprojectorから報告すると同じ警告が大量に重複するため、定義を
   * 読む時点で1回だけ報告する。ビュー用の文脈では省略される。
   */
  reportDiagnostic?(diagnostic: PluginDiagnostic): void;
  /**
   * assetsの中にそのファイルがあるか。`path`はassetsのrootからのパス（画像やフォントの
   * ノードが持つもの）。rootの外を指すパスは`false`。hostが渡さない文脈（静的版の
   * 組み立てなど）では無いので、無いときは調べない。
   */
  assetExists?(path: string): boolean;
}

/** 登録されたJSONファイル。pathはcontent root相対、hashは元のバイト列のSHA-256。 */
export interface PluginFileRecord {
  relativePath: string;
  hash: string;
  value: unknown;
}

/** 同じプラグインの登録JSONだけを、種類ごと・relativePath順に渡す。 */
export interface PluginFileValidationContext extends PluginDefinitionContext {
  pluginFiles: Readonly<Record<string, readonly PluginFileRecord[]>>;
}

/** descriptorを組み立てるときにCoreが渡す文脈 */
export interface PluginViewContext extends PluginDefinitionContext {
  /** このプラグインが登録したファイルだけ。relativePathの順。 */
  files?: readonly PluginFileRecord[];
  /**
   * 文書の要求locale。Node側で決まる。
   *
   * descriptorの並び順（`localeCompare`）や、生成する内容の言語に使う。
   * 画面に出す文字列の言語は、ブラウザ側が渡す`PluginRenderContext.locale`
   * （UI言語）が既に決めている。ここで要求言語を入れるのは、プラグインが
   * 作成する文書の内容と並び順が文書の言語に揃うべきだからである。
   */
  locale: string;
  /** 静的出力の生成中か。`true`のとき編集系の宣言は出力されない */
  isStatic: boolean;
  /**
   * いま開いているリソース。一覧なら一覧の元になるリソース、詳細なら表示中の
   * リソースが入る。開く対象が決まっていない場合は`undefined`。
   *
   * 同じkindでも**リソースごとにdescriptorが変わる**場合に使う。利用者が
   * 複数の定義リソースを別々の場所へ置き、それぞれ違う列や入力欄になる構成が
   * これに当たる。descriptorはkind単位、実データはリソース単位という差を、
   * ここで埋める。
   */
  target?: PluginResourceRecord;
  /** Node側で解決した、自前rendererに必要な最小データ。 */
  rendererData?: Readonly<Record<string, unknown>>;
}

/** descriptorそのもの、または文脈から組み立てる関数 */
export type PluginViewProvider =
  | PluginViewDescriptor
  | ((context: PluginViewContext) => PluginViewDescriptor);
