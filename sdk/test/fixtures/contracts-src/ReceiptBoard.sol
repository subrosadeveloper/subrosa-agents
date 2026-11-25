// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title  ReceiptBoard
/// @notice Public, private-by-default statements. Each epoch the reporter (the attested enclave key) posts ONE
///         Merkle root over every account it ran. Each leaf commits to an encrypted per-account statement:
///         only the account holder can decrypt theirs, anyone can check it was in the published root, and nobody
///         can see who else is in the book or what they hold.
///         Leaf = keccak256(bytes.concat(keccak256(abi.encode(bookId, epoch, accountTag, payloadHash)))) where
///         accountTag = keccak256(per-account secret) and payloadHash = keccak256(ciphertext).
///         Tree uses sorted-pair hashing (OpenZeppelin MerkleProof compatible).
contract ReceiptBoard {
    struct Book {
        address admin; //       brand Safe / desk Safe
        address reporter; //    enclave signing key
        bytes32 attestation; // hash of the TEE quote / app compose hash the reporter key was released to
        uint64 lastEpoch;
        uint64 rotationDelay; // fixed at open: how long the public sees a reporter change coming
    }

    struct Rotation {
        address reporter;
        bytes32 attestation;
        uint64 eta;
    }

    struct Root {
        bytes32 root;
        bytes32 dataHash; // hash of the encrypted blob bundle (stored off-chain, e.g. IPFS/Arweave)
        uint64 postedAt;
        uint32 leaves;
    }

    uint64 public constant MIN_ROTATION_DELAY = 1 days;
    /// @notice Upper bound on a book's rotation delay: a longer one would make replacing the reporter impractical.
    uint64 public constant MAX_ROTATION_DELAY = 30 days;

    mapping(bytes32 => Book) public books;
    mapping(bytes32 => Rotation) public pendingRotation;
    mapping(bytes32 => mapping(uint64 => Root)) public roots;
    /// @notice True while the book's admin has stopped the reporter. Only a completed rotation clears it.
    mapping(bytes32 => bool) public frozen;

    error Exists();
    error NotAdmin();
    error NotReporter();
    error BadEpoch();
    error BadDelay();
    error NotQueued();
    error TooEarly();
    error ZeroRoot();
    error Frozen();

    event BookOpened(bytes32 indexed id, address admin, address reporter, bytes32 attestation, uint64 rotationDelay);
    event RotationQueued(bytes32 indexed id, address reporter, bytes32 attestation, uint64 eta);
    event RotationCancelled(bytes32 indexed id, address reporter);
    event ReporterRotated(bytes32 indexed id, address reporter, bytes32 attestation);
    event ReporterFrozen(bytes32 indexed id, address reporter);
    event RootPosted(bytes32 indexed id, uint64 indexed epoch, bytes32 root, bytes32 dataHash, uint32 leaves);

    function bookId(address admin, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(admin, salt));
    }

    function openBook(bytes32 salt, address reporter, bytes32 attestation, uint64 rotationDelay)
        external
        returns (bytes32 id)
    {
        if (rotationDelay < MIN_ROTATION_DELAY || rotationDelay > MAX_ROTATION_DELAY) revert BadDelay();
        id = bookId(msg.sender, salt);
        if (books[id].admin != address(0)) revert Exists();
        books[id] = Book(msg.sender, reporter, attestation, 0, rotationDelay);
        emit BookOpened(id, msg.sender, reporter, attestation, rotationDelay);
    }

    /// @notice A new enclave build = a new reporter key. The change is public for `rotationDelay` before it lands.
    function queueRotation(bytes32 id, address reporter, bytes32 attestation) external {
        Book storage b = books[id];
        if (msg.sender != b.admin) revert NotAdmin();
        uint64 eta = uint64(block.timestamp) + b.rotationDelay;
        pendingRotation[id] = Rotation(reporter, attestation, eta);
        emit RotationQueued(id, reporter, attestation, eta);
    }

    /// @notice The admin drops a queued rotation before it lands; the current reporter stays.
    function cancelRotation(bytes32 id) external {
        if (msg.sender != books[id].admin) revert NotAdmin();
        Rotation memory r = pendingRotation[id];
        if (r.eta == 0) revert NotQueued();
        delete pendingRotation[id];
        emit RotationCancelled(id, r.reporter);
    }

    /// @notice The admin stops the reporter at once if its key is ever in doubt (removing power is instant). Nothing
    ///         already posted changes. Posting resumes only when a rotation lands, after the public delay; to keep
    ///         the same key after a false alarm, queue a rotation to it and wait the delay out.
    function freeze(bytes32 id) external {
        Book storage b = books[id];
        if (msg.sender != b.admin) revert NotAdmin();
        frozen[id] = true;
        emit ReporterFrozen(id, b.reporter);
    }

    function applyRotation(bytes32 id) external {
        Rotation memory r = pendingRotation[id];
        if (r.eta == 0) revert NotQueued();
        if (block.timestamp < r.eta) revert TooEarly();
        books[id].reporter = r.reporter;
        books[id].attestation = r.attestation;
        frozen[id] = false;
        delete pendingRotation[id];
        emit ReporterRotated(id, r.reporter, r.attestation);
    }

    /// @notice Epochs are strictly sequential: no gaps, no rewrites, so a skipped or edited statement is visible.
    function post(bytes32 id, uint64 epoch, bytes32 root, bytes32 dataHash, uint32 leaves) external {
        Book storage b = books[id];
        if (msg.sender != b.reporter || b.reporter == address(0)) revert NotReporter();
        if (frozen[id]) revert Frozen();
        if (epoch != b.lastEpoch + 1) revert BadEpoch();
        if (root == bytes32(0)) revert ZeroRoot();
        b.lastEpoch = epoch;
        roots[id][epoch] = Root(root, dataHash, uint64(block.timestamp), leaves);
        emit RootPosted(id, epoch, root, dataHash, leaves);
    }

    function leafOf(bytes32 id, uint64 epoch, bytes32 accountTag, bytes32 payloadHash) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(id, epoch, accountTag, payloadHash))));
    }

    function verify(bytes32 id, uint64 epoch, bytes32 accountTag, bytes32 payloadHash, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        bytes32 root = roots[id][epoch].root;
        if (root == bytes32(0)) return false;
        bytes32 h = leafOf(id, epoch, accountTag, payloadHash);
        for (uint256 i; i < proof.length; ++i) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encode(h, p)) : keccak256(abi.encode(p, h));
        }
        return h == root;
    }
}
