const stableId = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const blockMarker = /^<!--\s*block:\s*([a-z0-9-]+)(?:\s+aliases:\s*([a-z0-9-,\s]+?))?\s*-->$/;
const sectionMarker = /^<!--\s*section:\s*([a-z0-9-]+)\s*-->$/;
const blockTypes = new Set(['paragraph', 'blockquote', 'list', 'table', 'code', 'heading']);

export function lessonBlocks({ base }) {
  const basePath = base.replace(/\/$/, '');
  return (tree, file) => {
    const frontmatter = file.data.astro?.frontmatter;
    if (!Array.isArray(frontmatter?.sections)) return;

    const children = [];
    const sectionIds = new Set();
    const blockIds = new Set();
    const aliases = new Set();
    let pendingSection;
    let pendingBlock;
    let section;

    for (const node of tree.children) {
      if (node.type === 'definition') {
        rewriteInternalLinks(node, basePath);
        children.push(node);
        continue;
      }

      const sectionMatch = node.type === 'html' && sectionMarker.exec(node.value);
      if (sectionMatch) {
        const [, id] = sectionMatch;
        if (pendingSection || pendingBlock || !stableId.test(id) || sectionIds.has(id)) {
          file.fail(`Invalid section marker: ${id}`, node);
        }
        pendingSection = id;
        continue;
      }

      if (node.type === 'heading' && node.depth === 2) {
        const metadata = frontmatter.sections[sectionIds.size];
        if (!pendingSection || metadata?.id !== pendingSection || metadata.title !== flatText(node)) {
          file.fail('Each level-two heading needs a preceding section marker matching its frontmatter ID and title.', node);
        }
        const headingBlockId = `heading-${pendingSection}`;
        if (blockIds.has(headingBlockId) || aliases.has(headingBlockId)) {
          file.fail(`Duplicate heading block ID: ${headingBlockId}`, node);
        }
        blockIds.add(headingBlockId);
        addProperties(node, { id: pendingSection, 'data-block-id': headingBlockId });
        section = {
          type: 'lessonSection',
          data: { hName: 'section', hProperties: { 'data-section-id': pendingSection } },
          children: [node],
        };
        children.push(section);
        sectionIds.add(pendingSection);
        pendingSection = undefined;
        continue;
      }

      const blockMatch = node.type === 'html' && blockMarker.exec(node.value);
      if (blockMatch) {
        const [, id, aliasList] = blockMatch;
        if (!section || pendingSection || pendingBlock || !stableId.test(id) || blockIds.has(id) || aliases.has(id)) {
          file.fail(`Invalid block marker: ${id}`, node);
        }
        blockIds.add(id);
        const blockAliases = aliasList?.split(',').map(alias => alias.trim()) ?? [];
        for (const alias of blockAliases) {
          if (!stableId.test(alias) || blockIds.has(alias) || aliases.has(alias)) file.fail(`Invalid block alias: ${alias}`, node);
          aliases.add(alias);
        }
        pendingBlock = { id, aliases: blockAliases };
        continue;
      }

      if (!section || pendingSection) file.fail('Lesson text must be inside a marked section.', node);
      if (blockTypes.has(node.type)) {
        if (!pendingBlock) file.fail('Add a stable block marker before this passage.', node);
        const properties = { 'data-block-id': pendingBlock.id };
        if (pendingBlock.aliases.length) properties['data-block-aliases'] = pendingBlock.aliases.join(' ');
        addProperties(node, properties);
        pendingBlock = undefined;
      } else if (pendingBlock) {
        file.fail('The block marker must precede a paragraph, list, heading, quote, table, or code block.', node);
      }
      rewriteInternalLinks(node, basePath);
      section.children.push(node);
    }

    if (pendingSection || pendingBlock || frontmatter.sections.length !== sectionIds.size) {
      file.fail('The lesson has an unused section or block marker, or missing section headings.');
    }
    tree.children = children;
  };
}

function addProperties(node, properties) {
  node.data ??= {};
  node.data.hProperties = { ...node.data.hProperties, ...properties };
}

function flatText(node) {
  return node.value ?? node.children?.map(flatText).join('') ?? '';
}

function rewriteInternalLinks(node, basePath) {
  if (typeof node.url === 'string' && /^\/(?!\/)/.test(node.url)) {
    node.url = `${basePath}${node.url}`;
  }
  node.children?.forEach(child => rewriteInternalLinks(child, basePath));
}
