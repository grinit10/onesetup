# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

The Windows installers of Onesetup Desktop (`Onesetup-<version>-windows-setup.exe` and `Onesetup-<version>-windows-portable.exe`) are signed. Windows names **SignPath Foundation** as their publisher.

Only files built by this repository's GitHub Actions, from the source code in this repository, are signed. A release is signed only after a maintainer approves its signing request.

## Team roles

- **Committers and reviewers:** [grinit10](https://github.com/grinit10). Changes from anyone else arrive as pull requests, and a committer reviews them before they are merged.
- **Approvers:** [grinit10](https://github.com/grinit10). Every signing request is approved by hand.

All team members use multi-factor authentication for GitHub and SignPath.

## Privacy

Onesetup sends anonymous usage counts to PostHog: which feature was used, in which app, with the Onesetup version and the operating system family. Counts are on by default, both apps say so the first time they count, and you can turn them off with `onesetup adoption off`, under **Home → Usage reporting** in the desktop app, or by setting `DO_NOT_TRACK=1`. Nothing is sent in CI. Detailed desktop usage is sent only if you turn it on. Reports never contain chat contents, command arguments, account details, repository names, file paths, or credentials. [Usage reporting](./docs/adoption.md) lists everything that is collected.

Apart from these reports, Onesetup does not transfer any information to other networked systems unless you ask it to, for example by starting an agent or an MCP server you configured.

## Setting up signing

These steps are for maintainers. Until they are done, releases build unsigned Windows installers, as before.

1. Apply for the open-source program at [signpath.org](https://signpath.org/apply) and wait for approval.
2. In SignPath, add the predefined trusted build system **GitHub.com** to the organization, create a project with the slug `onesetup`, and link the trusted build system to it.
3. Add an artifact configuration to the project and make it the default. The installers arrive in one ZIP file, and the workflow passes the release's version, such as `0.3.0`:

   ```xml
   <?xml version="1.0" encoding="utf-8"?>
   <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
     <parameters>
       <parameter name="version" required="true" />
     </parameters>
     <zip-file>
       <pe-file-set product-name="Onesetup" product-version="${version}">
         <include path="Onesetup-*-windows-setup.exe" />
         <include path="Onesetup-*-windows-portable.exe" />
         <for-each>
           <authenticode-sign />
         </for-each>
       </pe-file-set>
     </zip-file>
   </artifact-configuration>
   ```

4. Create a signing policy with the slug `release-signing`, using the release certificate, with yourself as approver.
5. Create a CI user or API token in SignPath that may submit signing requests for that policy.
6. In this repository's settings, under **Secrets and variables → Actions**, add the secret `SIGNPATH_API_TOKEN` with that token, and the variable `SIGNPATH_ORGANIZATION_ID` with your SignPath organization ID. Different project or policy slugs go in the variables `SIGNPATH_PROJECT_SLUG` and `SIGNPATH_SIGNING_POLICY_SLUG`.

From then on, pushing a version tag starts the release as before. The `sign-windows` job waits up to 80 minutes for you to approve the signing request on signpath.io, checks both signatures, and the draft release gets the signed installers.

A newly signed app can still show the warning for a while, until Windows has seen enough downloads of it to trust it.
