import * as vscode from 'vscode';
import * as path from 'node:path';

type Associations = {
    file?: string;
    fileNames?: Record<string, string>;
    fileExtensions?: Record<string, string>;
    languageIds?: Record<string, string>;
};
type Theme = Associations & {
    light?: Associations;
    highContrast?: Associations;
    iconDefinitions: Record<string, {
        iconPath?: string;
        fontCharacter?: string;
        fontColor?: string;
        fontId?: string;
    }>;
    fonts?: { id: string; src: { path: string }[]; size?: string }[];
};

function lowercase(map?: Record<string, string>) {
    return Object.fromEntries(Object.entries(map ?? {}).map(([name, icon]) => [name.toLowerCase(), icon]));
}

export function withinRoot(root: string, file: string) {
    const relative = path.relative(root, file);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export async function loadIcons(web: vscode.Webview) {
    const id = vscode.workspace.getConfiguration('workbench').get<string>('iconTheme');
    if (!id) return;
    for (const extension of vscode.extensions.all) {
        const contribution = extension.packageJSON.contributes?.iconThemes?.find((entry: { id: string }) => entry.id === id);
        if (!contribution) continue;
        const root = extension.extensionUri;
        const manifest = vscode.Uri.joinPath(root, contribution.path);
        if (!withinRoot(root.fsPath, manifest.fsPath)) return;
        const theme: Theme = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(manifest)).toString('utf8'));
        const kind = vscode.window.activeColorTheme.kind;
        const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
        const contrast = kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight;
        const layers = [contrast && theme.highContrast, light && theme.light, theme].filter((layer): layer is Associations => !!layer);
        for (const layer of layers) {
            layer.fileNames = lowercase(layer.fileNames);
            layer.fileExtensions = lowercase(layer.fileExtensions);
        }
        const languages = new Map<string, string>();
        for (const ext of vscode.extensions.all) {
            for (const language of ext.packageJSON.contributes?.languages ?? []) {
                for (const suffix of language.extensions ?? []) languages.set(suffix.slice(1).toLowerCase(), language.id);
            }
        }
        const asset = (relative: string) => {
            const uri = vscode.Uri.joinPath(manifest, '..', relative);
            if (!withinRoot(root.fsPath, uri.fsPath)) return;
            return web.asWebviewUri(uri).toString();
        };
        const lookup = (file: string) => {
            const name = path.posix.basename(file).toLowerCase();
            const directory = path.posix.basename(path.posix.dirname(file)).toLowerCase();
            const lookup = (key: keyof Omit<Associations, 'file'>, value: string) => {
                for (const layer of layers) {
                    const map = layer[key];
                    const match = map?.[`${directory}/${value}`] ?? map?.[value];
                    if (typeof match === 'string') return match;
                }
            };
            let icon = lookup('fileNames', name);
            let language: string | undefined;
            // Match compound extensions such as test.ts before ts.
            for (let dot = name.indexOf('.'); !icon && dot >= 0; dot = name.indexOf('.', dot + 1)) {
                const suffix = name.slice(dot + 1);
                icon = lookup('fileExtensions', suffix);
                language ??= languages.get(suffix);
            }
            icon ??= language && lookup('languageIds', language);
            icon ??= layers.find(layer => layer.file)?.file;
            const definition = icon && theme.iconDefinitions?.[icon];
            if (!definition) return;
            if (definition.iconPath) return { image: asset(definition.iconPath) };
            const font = theme.fonts?.find(item => !definition.fontId || item.id === definition.fontId);
            const glyph = definition.fontCharacter;
            if (!font?.src?.[0]?.path || !glyph) return;
            const code = /^\\[0-9a-f]{1,6}$/i.test(glyph) ? parseInt(glyph.slice(1), 16) : undefined;
            if (code !== undefined && code > 0x10ffff) return;
            const character = code === undefined ? glyph : String.fromCodePoint(code);
            return { font: asset(font.src[0].path), size: font.size, character, color: definition.fontColor };
        };
        return { root, lookup };
    }
}
