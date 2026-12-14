// Older WebViews discard entire @layer blocks. Mirror Tailwind's layers in
// source order only for engines without layers; leave modern cascade intact.
export default {
  plugins: [{
    postcssPlugin: "kuku-webview-fallbacks",
    OnceExit(root, { AtRule }) {
      // Keep a bounded viewport on older mobile WebViews. Newer engines
      // prefer the dynamic value when browser controls open or close.
      root.walkDecls(/^(min-|max-)?(width|height)$/, decl => {
        const value = decl.value.replace(/(\d)dv([hw])\b/g, "$1v$2");
        if (value === decl.value || decl.parent.type !== "rule") return;
        // A bare vh declaration before dvh would be lost when var() is
        // expanded at computed-value time (e.g. the safe-area inset).
        const rule = decl.parent.clone({ nodes: [decl.clone({ value })] });
        decl.parent.after(new AtRule({ name: "supports", params: "not (height: 1dvh)" }).append(rule));
      });
      const legacy = new AtRule({ name: "supports", params: "not (color: revert-layer)" });
      for (const rule of root.nodes) {
        if (rule.type === "atrule" && rule.name === "layer" && rule.nodes) {
          for (const child of rule.nodes) legacy.append(child.clone());
        }
      }
      if (legacy.nodes?.length) root.prepend(legacy);
    },
  }],
};
