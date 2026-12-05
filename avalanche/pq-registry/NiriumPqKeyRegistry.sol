// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Nirium Protocol Contributors
pragma solidity 0.8.28;

/// @title NiriumPqKeyRegistry
/// @notice Each address registers, once, the sha-256 of its own ML-DSA-65 (NIST FIPS 204) public key.
/// A Nirium receipt may carry a second, post-quantum signature next to the payer's EIP-191 one.
/// That signature alone does not say whose key it is: this registry does. Verifiers accept a
/// receipt's `pq` key only if it is the key the payer registered here, in a block before the payment.
///
/// Only the first registration counts and it can never change. Why: after secp256k1 is broken,
/// whoever recovers the payer's key could otherwise register a key of their own and sign forged
/// receipts. A registration made before that day cannot be replaced.
///
/// No admin, no owner, no upgrade, no funds, no fees. It stores 32 bytes per address and nothing else.
contract NiriumPqKeyRegistry {
    struct Registration {
        bytes32 keyId;
        uint64 blockNumber;
        uint64 timestamp;
    }

    mapping(address => Registration) private registrations;

    event PqKeyRegistered(address indexed account, bytes32 indexed keyId, uint64 blockNumber);

    error AlreadyRegistered(bytes32 keyId);
    error EmptyKeyId();

    /// @param keyId sha-256 of the raw ML-DSA-65 public key (1,952 bytes).
    function register(bytes32 keyId) external {
        if (keyId == bytes32(0)) revert EmptyKeyId();
        bytes32 existing = registrations[msg.sender].keyId;
        if (existing != bytes32(0)) revert AlreadyRegistered(existing);
        registrations[msg.sender] = Registration(keyId, uint64(block.number), uint64(block.timestamp));
        emit PqKeyRegistered(msg.sender, keyId, uint64(block.number));
    }

    /// @return keyId zero when the address never registered.
    function registrationOf(address account) external view returns (bytes32 keyId, uint64 blockNumber, uint64 timestamp) {
        Registration memory r = registrations[account];
        return (r.keyId, r.blockNumber, r.timestamp);
    }
}
