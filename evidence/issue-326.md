# Issue 326: published image evidence

The release workflow publishes `ghcr.io/<owner>/<repository>:vMAJOR.MINOR.PATCH`
for pushed version tags. It pulls that tag back and runs the same Docker smoke as
issue 325, including doctor, Bubblewrap, and the image history and environment
checks. Only the highest stable version tag also updates `latest`, after the
smoke passes; publishing an older version does not move it backwards.

The first push creates a private GitHub Container Registry package. A person must
change the package visibility to public in its package settings after that push.
Until then, anonymous pulls cannot use it. An actual release run and public pull
remain to be observed after the workflow lands and a version tag is pushed.
